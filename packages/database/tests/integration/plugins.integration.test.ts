import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { LockWaitTimeout, MigrationCancelled } from "@/migrations";
import {
  PLUGIN_MIGRATIONS_SCHEMA,
  makePluginDatabase,
  pluginMigrationLock,
  pluginMigratorLayer,
  runPluginMigrations,
} from "@/plugins";
import { makePluginManager, type PluginManagerOptions, type PluginManagerShape } from "@neotamia/ntplatform-core";
import { testDatabaseUrl } from "@neotamia/ntplatform-database/test-support";
import { definePlugin, type Logger, type PluginDefinition } from "@neotamia/ntplatform-sdk";
import { PluginDatabase, connectPluginDatabase, type PluginDb } from "@neotamia/ntplatform-sdk/database";
import { sql } from "drizzle-orm";
import { Context, Effect } from "effect";
import postgres, { PostgresError } from "postgres";
import {
  STUCK_GATE,
  brokenPlugin,
  databasePlugin,
  migrationsOf,
  notesV2,
  slowPlugin,
  stuckPlugin,
} from "../fixtures/plugins";
import * as journal from "../fixtures/journal/schema";
import * as notes from "../fixtures/notes/schema";

let databaseUrl: string;
let client: postgres.Sql;

const silent: Logger = { info() {}, warn() {}, error() {} };

beforeAll(() => {
  databaseUrl = testDatabaseUrl();
  client = postgres(databaseUrl, { max: 2, onnotice: () => {} });
});

beforeEach(async () => {
  await dropPluginSchemas();
});

/** Back to a database where no plugin ever migrated. */
async function dropPluginSchemas() {
  const schemas = [
    "plugin_notes",
    "plugin_journal",
    "plugin_broken",
    "plugin_slow",
    "plugin_stuck",
    PLUGIN_MIGRATIONS_SCHEMA,
  ];
  await client.unsafe(`drop schema if exists ${schemas.map(schema => `"${schema}"`).join(", ")} cascade`);
}

afterAll(async () => {
  await client.end();
});

/** A manager backed by the test database, with the given plugins registered. */
async function managerWith(
  plugins: readonly PluginDefinition[],
  options: PluginManagerOptions = {}
): Promise<PluginManagerShape> {
  const manager = await Effect.runPromise(
    makePluginManager({
      ...options,
      logger: () => silent,
      services: Context.make(PluginDatabase, makePluginDatabase(databaseUrl)),
    }).pipe(Effect.provide(pluginMigratorLayer(databaseUrl)))
  );
  await Effect.runPromise(Effect.forEach(plugins, manager.register, { discard: true }));
  return manager;
}

const tablesOf = async (schema: string) =>
  (
    await client<{ table_name: string }[]>`
      select table_name from information_schema.tables where table_schema = ${schema} order by table_name`
  ).map(row => row.table_name);

const appliedMigrations = async (table: string) =>
  (await client.unsafe<{ name: string }[]>(`select name from "${PLUGIN_MIGRATIONS_SCHEMA}"."${table}"`)).map(
    row => row.name
  );

const schemaExists = async (schema: string) =>
  (await client`select 1 from pg_namespace where nspname = ${schema}`).length > 0;

const columnsOfNotes = async () =>
  (
    await client<{ column_name: string }[]>`
      select column_name from information_schema.columns
      where table_schema = 'plugin_notes' and table_name = 'entries' order by ordinal_position`
  ).map(row => row.column_name);

describe("plugin migrations", () => {
  test("two plugins migrate into separate schemas, each with its own migrations table", async () => {
    const manager = await managerWith([databasePlugin("notes"), databasePlugin("journal")]);
    await Effect.runPromise(manager.enableAll);

    expect((await Effect.runPromise(manager.list)).map(plugin => plugin.state)).toEqual(["enabled", "enabled"]);
    expect(await tablesOf("plugin_notes")).toEqual(["entries"]);
    expect(await tablesOf("plugin_journal")).toEqual(["entries"]);
    expect(await tablesOf(PLUGIN_MIGRATIONS_SCHEMA)).toEqual(["plugin_journal", "plugin_notes"]);
    expect(await appliedMigrations("plugin_notes")).toEqual([expect.stringMatching(/_create_entries$/)]);
    await Effect.runPromise(manager.disableAll);
  });

  test("migrating again is a no-op", async () => {
    const plugin = { pluginId: "notes", folder: migrationsOf("notes") };
    await runPluginMigrations(databaseUrl, plugin);
    await client`insert into plugin_notes.entries (id, body) values (gen_random_uuid(), 'kept')`;

    await runPluginMigrations(databaseUrl, plugin);
    expect(await appliedMigrations("plugin_notes")).toHaveLength(1);
    expect([...(await client`select body from plugin_notes.entries`)]).toEqual([{ body: "kept" }]);
  });

  test("concurrent migrators wait for the lock instead of racing", async () => {
    const plugin = { pluginId: "notes", folder: migrationsOf("notes") };
    // Without the lock, the runs would all see an empty migrations table and the later ones would
    // fail on `CREATE SCHEMA "plugin_notes"`.
    await Promise.all(Array.from({ length: 5 }, () => runPluginMigrations(databaseUrl, plugin)));
    expect(await appliedMigrations("plugin_notes")).toHaveLength(1);
    expect(await tablesOf("plugin_notes")).toEqual(["entries"]);
  });

  test("a broken migration leaves the plugin failed, and rolls back what it created", async () => {
    const manager = await managerWith([brokenPlugin]);
    expect(await Effect.runPromise(manager.enable("broken"))).toEqual({
      id: "broken",
      name: "Broken",
      state: "failed",
      // What the database answered may quote the plugin's SQL: only the error's type is shown.
      failure: {
        reason: "migration",
        message: "migrations failed (42704)",
        hostMessage: true,
        errorType: "MigrationFailed",
      },
    });
    // The pending migrations run in one transaction: the schema it created was rolled back. Its
    // empty migrations table stays, as Drizzle creates it before that transaction.
    expect(await schemaExists("plugin_broken")).toBe(false);
    expect(await appliedMigrations("plugin_broken")).toEqual([]);
  });

  test("two plugins run their first migrations in parallel on a fresh database", async () => {
    for (let attempt = 0; attempt < 10; attempt++) {
      // oxlint-disable-next-line no-await-in-loop -- each attempt starts from a fresh database.
      await dropPluginSchemas();
      // oxlint-disable-next-line no-await-in-loop -- the two runs of one attempt are the parallel part.
      await Promise.all([
        runPluginMigrations(databaseUrl, { pluginId: "notes", folder: migrationsOf("notes") }),
        runPluginMigrations(databaseUrl, { pluginId: "journal", folder: migrationsOf("journal") }),
      ]);
    }
    expect(await tablesOf(PLUGIN_MIGRATIONS_SCHEMA)).toEqual(["plugin_journal", "plugin_notes"]);
  });

  test("migrations that outlive the timeout finish, and a later enable starts the plugin", async () => {
    const manager = await managerWith([slowPlugin], { migrationTimeout: "100 millis" });
    expect(await Effect.runPromise(manager.enable("slow"))).toMatchObject({
      state: "failed",
      failure: { reason: "pending" },
    });
    // The next enable waits for the run still going on, then finds nothing left to apply.
    expect(await Effect.runPromise(manager.enable("slow"))).toMatchObject({ state: "enabled" });
    expect(await appliedMigrations("plugin_slow")).toHaveLength(1);
    expect(await tablesOf("plugin_slow")).toEqual(["entries"]);
    await Effect.runPromise(manager.close);
  });

  test("a host blocked past the lock wait fails as locked, and enableAll retries it", async () => {
    // Another host holds the lock of the notes migrations.
    const other = await client.reserve();
    const [classId, objectId] = pluginMigrationLock("notes");
    await other`select pg_advisory_lock(${classId}, ${objectId})`;
    try {
      const run = runPluginMigrations(databaseUrl, {
        pluginId: "notes",
        folder: migrationsOf("notes"),
        timeout: "200 millis",
      });
      await expect(run).rejects.toBeInstanceOf(LockWaitTimeout);

      const manager = await managerWith([databasePlugin("notes")], { migrationTimeout: "200 millis" });
      expect(await Effect.runPromise(manager.enable("notes"))).toMatchObject({
        state: "failed",
        failure: { reason: "locked" },
      });
      await other`select pg_advisory_unlock(${classId}, ${objectId})`;
      await Effect.runPromise(manager.enableAll);
      expect(await Effect.runPromise(manager.status("notes"))).toMatchObject({ state: "enabled" });
      await Effect.runPromise(manager.close);
    } finally {
      await other`select pg_advisory_unlock_all()`;
      other.release();
    }
  });

  test("a migration that waits too long for a table another session uses fails as locked, and is retried", async () => {
    await runPluginMigrations(databaseUrl, { pluginId: "notes", folder: migrationsOf("notes") });
    // Another session reads the table the next migration alters, in a transaction left open.
    const reader = await client.reserve();
    await reader`begin`;
    await reader`select * from plugin_notes.entries`;
    try {
      const run = runPluginMigrations(databaseUrl, {
        pluginId: "notes",
        folder: migrationsOf("notes-v2"),
        timeout: "400 millis",
      });
      await expect(run).rejects.toMatchObject({ name: "LockWaitTimeout", lock: "table" });

      const manager = await managerWith([notesV2(false)], { migrationTimeout: "400 millis" });
      expect(await Effect.runPromise(manager.enable("notes"))).toMatchObject({
        state: "failed",
        failure: { reason: "locked" },
      });
      // Rolled back: the column is not there, and the migration is not recorded.
      expect(await columnsOfNotes()).toEqual(["id", "body"]);
      await reader`commit`;
      expect(await Effect.runPromise(manager.retryFailed())).toEqual(["notes"]);
      expect(await Effect.runPromise(manager.status("notes"))).toMatchObject({ state: "enabled" });
      expect(await columnsOfNotes()).toEqual(["id", "body", "pinned"]);
      await Effect.runPromise(manager.close);
    } finally {
      await reader`rollback`.catch(() => {});
      reader.release();
    }
  });

  test("a migration stops without applying DDL when the connection holding its lock is lost", async () => {
    const run = runPluginMigrations(databaseUrl, {
      pluginId: "notes",
      folder: migrationsOf("notes"),
      // A replacement session would not hold the lock: the migration must not continue on it.
      onLocked: async pid => {
        await client`select pg_terminate_backend(${pid})`;
        await Bun.sleep(100);
      },
    });
    await expect(run).rejects.toThrow("the connection holding the migration lock was lost");
    expect(await schemaExists("plugin_notes")).toBe(false);
    expect(await tablesOf(PLUGIN_MIGRATIONS_SCHEMA)).not.toContain("plugin_notes");
  });

  test("a connection lost while waiting for the lock keeps the driver error", async () => {
    const [classId, objectId] = pluginMigrationLock("notes");
    const holder = await client.reserve();
    await holder`select pg_advisory_lock(${classId}, ${objectId})`;
    const run = runPluginMigrations(databaseUrl, {
      pluginId: "notes",
      folder: migrationsOf("notes"),
      timeout: "10 seconds",
    });
    try {
      const waitingPid = async () => (await migrationLockHolders("notes")).find(row => !row.granted)?.pid;
      await eventually(async () => (await waitingPid()) !== undefined);
      const pid = await waitingPid();
      if (pid === undefined) throw new Error("the migration is not waiting for the lock");
      await client`select pg_terminate_backend(${pid})`;
      const error: unknown = await run.catch((cause: unknown) => cause);
      expect(error).toBeInstanceOf(PostgresError);
      expect((error as PostgresError).code).toBe("57P01");
      expect((error as Error).message).not.toContain("the connection holding the migration lock was lost");
    } finally {
      await holder`select pg_advisory_unlock_all()`;
      holder.release();
      await run.catch(() => {});
    }
  });
});

/** Polls `check` until it holds, for at most `millis`. */
async function eventually(check: () => Promise<boolean>, millis = 5000): Promise<void> {
  const deadline = Date.now() + millis;
  // oxlint-disable-next-line no-await-in-loop -- polling: each check waits for the previous one.
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    // oxlint-disable-next-line no-await-in-loop -- see above.
    await Bun.sleep(20);
  }
}

/** Sessions that hold, or wait for, the advisory lock of a plugin's migrations. */
const migrationLockHolders = async (pluginId: string) => {
  const [classId, objectId] = pluginMigrationLock(pluginId);
  const rows = await client<{ pid: number; granted: boolean }[]>`
    select pid, granted from pg_locks
    where locktype = 'advisory' and classid = ${classId >>> 0}::bigint::oid and objid = ${objectId >>> 0}::bigint::oid
      and objsubid = 2`;
  return [...rows];
};

/** The session of a migration that waits for {@link STUCK_GATE}, once there is one. */
const stuckSession = async () =>
  (
    await client<{ pid: number }[]>`
      select pid from pg_stat_activity
      where wait_event_type = 'Lock' and query like ${`%pg_advisory_xact_lock(${STUCK_GATE})%`}`
  )[0]?.pid;

describe("a shutdown during migrations", () => {
  test("cancels a migration halfway, rolls all of it back and releases its lock; a later run applies it", async () => {
    // Another session holds the gate: the migration stops after its first two statements.
    const gate = await client.reserve();
    await gate`select pg_advisory_lock(${STUCK_GATE})`;
    try {
      const manager = await managerWith([stuckPlugin], {
        migrationTimeout: "5 minutes",
        shutdownTimeout: "5 seconds",
      });
      // An admin's enable, holding the manager while the migration runs.
      const enabling = Effect.runPromise(manager.enable("stuck"));
      await eventually(async () => (await stuckSession()) !== undefined);
      const pid = await stuckSession();
      if (pid === undefined) throw new Error("the migration is not waiting");
      expect(await migrationLockHolders("stuck")).toEqual([{ pid, granted: true }]);

      const started = performance.now();
      await Effect.runPromise(manager.disableAll);
      expect(performance.now() - started).toBeLessThan(2000);
      expect(await enabling).toMatchObject({
        state: "failed",
        failure: { reason: "interrupted", message: "the host stopped while the migrations were running" },
      });
      // Nothing is left: no schema, no table, no recorded migration, no session, no lock.
      expect(await schemaExists("plugin_stuck")).toBe(false);
      expect(await appliedMigrations("plugin_stuck")).toEqual([]);
      expect(await client`select 1 from pg_stat_activity where pid = ${pid}`).toHaveLength(0);
      expect(await migrationLockHolders("stuck")).toEqual([]);

      // The next start migrates it again, all of it.
      await gate`select pg_advisory_unlock(${STUCK_GATE})`;
      await Effect.runPromise(manager.enableAll);
      expect(await Effect.runPromise(manager.status("stuck"))).toMatchObject({ state: "enabled" });
      expect(await tablesOf("plugin_stuck")).toEqual(["entries", "labels"]);
      expect(await appliedMigrations("plugin_stuck")).toHaveLength(1);
      await Effect.runPromise(manager.close);
    } finally {
      await gate`select pg_advisory_unlock_all()`;
      gate.release();
    }
  });

  test("a session the cancellation cannot terminate still ends within seconds, with its lock", async () => {
    // A role with one connection: the migration takes it, and the termination finds none left.
    const role = "ntplatform_limited";
    if ((await client`select 1 from pg_roles where rolname = ${role}`).length > 0) {
      await client.unsafe(`drop owned by ${role}`);
      await client.unsafe(`drop role ${role}`);
    }
    await client.unsafe(`create role ${role} login password 'limited' connection limit 1`);
    await client.unsafe(`grant create on database ${new URL(databaseUrl).pathname.slice(1)} to ${role}`);
    const limited = new URL(databaseUrl);
    limited.username = role;
    limited.password = "limited";
    const gate = await client.reserve();
    await gate`select pg_advisory_lock(${STUCK_GATE})`;
    try {
      const controller = new AbortController();
      const run = runPluginMigrations(limited.href, {
        pluginId: "stuck",
        folder: migrationsOf("stuck"),
        timeout: "5 minutes",
        signal: controller.signal,
      });
      await eventually(async () => (await stuckSession()) !== undefined);
      controller.abort();
      const error: unknown = await run.catch((cause: unknown) => cause);
      if (!(error instanceof MigrationCancelled)) throw new Error("the run was not cancelled", { cause: error });
      // The termination finds no connection for the role, unless the session saw its client
      // gone first and freed it: either way, it does not wait for the statement to end.
      expect(error.termination).not.toBe("none");
      // Gone within the client check interval, not when its statement ends (lock_timeout: 2.5 min).
      const started = performance.now();
      await eventually(
        async () => (await stuckSession()) === undefined && (await migrationLockHolders("stuck")).length === 0,
        3000
      );
      expect(performance.now() - started).toBeLessThan(2500);
      expect(await schemaExists("plugin_stuck")).toBe(false);
    } finally {
      await gate`select pg_advisory_unlock_all()`;
      gate.release();
      await eventually(
        async () => (await client`select 1 from pg_stat_activity where usename = ${role}`).length === 0,
        10_000
      );
      await dropPluginSchemas();
      await client.unsafe(`drop owned by ${role}`);
      await client.unsafe(`drop role ${role}`);
    }
  }, 20_000);

  test("a run aborted while it waits for another host's lock fails as cancelled, and leaves no session", async () => {
    const other = await client.reserve();
    const [classId, objectId] = pluginMigrationLock("notes");
    await other`select pg_advisory_lock(${classId}, ${objectId})`;
    try {
      const controller = new AbortController();
      const run = runPluginMigrations(databaseUrl, {
        pluginId: "notes",
        folder: migrationsOf("notes"),
        signal: controller.signal,
      });
      await eventually(async () => (await migrationLockHolders("notes")).length === 2);
      controller.abort();
      await expect(run).rejects.toBeInstanceOf(MigrationCancelled);
      expect(await migrationLockHolders("notes")).toEqual([{ pid: expect.any(Number), granted: true }]);
      expect(await schemaExists("plugin_notes")).toBe(false);
    } finally {
      await other`select pg_advisory_unlock_all()`;
      other.release();
    }
  });
});

describe("plugin upgrades", () => {
  test("replace applies the new version's migrations", async () => {
    const manager = await managerWith([databasePlugin("notes")]);
    await Effect.runPromise(manager.enable("notes"));
    expect(await Effect.runPromise(manager.replace("notes", notesV2(false)))).toMatchObject({ state: "enabled" });
    expect(await appliedMigrations("plugin_notes")).toEqual([
      expect.stringMatching(/_create_entries$/),
      expect.stringMatching(/_add_pinned$/),
    ]);
    expect(await columnsOfNotes()).toEqual(["id", "body", "pinned"]);
    await Effect.runPromise(manager.disableAll);
  });

  test("a rollback keeps the new migrations and the previous version runs on them", async () => {
    const manager = await managerWith([databasePlugin("notes")]);
    await Effect.runPromise(manager.enable("notes"));
    const error = await Effect.runPromise(Effect.flip(manager.replace("notes", notesV2(true))));
    expect(error).toMatchObject({ _tag: "ReplaceFailed", reason: "enable failed (Error)", restored: true });
    // Migrations are forward only: the previous version must, and does, run on the new schema.
    expect(await Effect.runPromise(manager.status("notes"))).toMatchObject({ name: "notes", state: "enabled" });
    expect(await appliedMigrations("plugin_notes")).toHaveLength(2);
    expect(await columnsOfNotes()).toEqual(["id", "body", "pinned"]);
    await Effect.runPromise(manager.disableAll);
  });
});

describe("plugin database", () => {
  test("two connects from one plugin share its pool, whose search_path is only its schema", async () => {
    const connected: PluginDb[] = [];
    const plugin = definePlugin({
      id: "notes",
      name: "Notes",
      migrations: migrationsOf("notes"),
      requires: [PluginDatabase],
      enable: Effect.gen(function* () {
        connected.push(yield* connectPluginDatabase, yield* connectPluginDatabase);
      }),
    });
    const manager = await managerWith([plugin]);
    await Effect.runPromise(manager.enable("notes"));
    const [first, second] = connected;
    if (!first || !second) throw new Error("the plugin did not connect");
    expect(second).toBe(first);
    expect(await first.execute(sql`show search_path`)).toEqual([{ search_path: "plugin_notes" }]);

    // The pool closes with the plugin, once, and the next enable opens a new one.
    await Effect.runPromise(manager.disable("notes"));
    await expect(first.execute(sql`select 1`)).rejects.toThrow();
    await Effect.runPromise(manager.enable("notes"));
    expect(connected[2]).not.toBe(first);
    expect(await connected[2]?.execute(sql`select 1 as one`)).toEqual([{ one: 1 }]);
    await Effect.runPromise(manager.close);
  });

  test("a plugin reads and writes through its own schema only", async () => {
    let notesDb: PluginDb | undefined;
    let journalDb: PluginDb | undefined;
    const manager = await managerWith([
      databasePlugin("notes", db => (notesDb = db)),
      databasePlugin("journal", db => (journalDb = db)),
    ]);
    await Effect.runPromise(manager.enableAll);
    expect((await Effect.runPromise(manager.list)).map(plugin => plugin.state)).toEqual(["enabled", "enabled"]);
    if (!notesDb || !journalDb) throw new Error("the plugins did not connect");

    await notesDb.insert(notes.entries).values({ id: crypto.randomUUID(), body: "from notes" });
    expect(await notesDb.select({ body: notes.entries.body }).from(notes.entries)).toEqual([{ body: "from notes" }]);
    expect(await journalDb.select().from(journal.entries)).toEqual([]);

    // Unqualified names resolve in the plugin's schema, never in the host's or another plugin's.
    expect(await notesDb.execute(sql`select body from entries`)).toEqual([{ body: "from notes" }]);
    expect(await journalDb.execute(sql`select body from entries`)).toEqual([]);
    await expect(notesDb.execute(sql`select * from todos`)).rejects.toThrow();

    // Disabling the plugin closes its connections.
    await Effect.runPromise(manager.disable("notes"));
    await expect(notesDb.execute(sql`select 1`)).rejects.toThrow();
    await Effect.runPromise(manager.disableAll);
  });
});
