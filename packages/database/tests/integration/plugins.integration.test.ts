import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { PLUGIN_MIGRATIONS_SCHEMA, makePluginDatabase, pluginMigratorLayer, runPluginMigrations } from "@/plugins";
import { makePluginManager, type PluginManagerShape } from "@neotamia/ntplatform-core";
import { testDatabaseUrl } from "@neotamia/ntplatform-database/test-support";
import type { Logger, PluginDefinition } from "@neotamia/ntplatform-sdk";
import { PluginDatabase, type PluginDb } from "@neotamia/ntplatform-sdk/database";
import { sql } from "drizzle-orm";
import { Context, Effect } from "effect";
import postgres from "postgres";
import { brokenPlugin, databasePlugin, migrationsOf, notesV2 } from "../fixtures/plugins";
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
  const schemas = ["plugin_notes", "plugin_journal", "plugin_broken", PLUGIN_MIGRATIONS_SCHEMA];
  await client.unsafe(`drop schema if exists ${schemas.map(schema => `"${schema}"`).join(", ")} cascade`);
});

afterAll(async () => {
  await client.end();
});

/** A manager backed by the test database, with the given plugins registered. */
async function managerWith(plugins: readonly PluginDefinition[]): Promise<PluginManagerShape> {
  const manager = await Effect.runPromise(
    makePluginManager({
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

  test("a broken migration leaves the plugin failed and the database untouched", async () => {
    const manager = await managerWith([brokenPlugin]);
    expect(await Effect.runPromise(manager.enable("broken"))).toEqual({
      id: "broken",
      name: "Broken",
      state: "failed",
      failure: { reason: "migration", message: 'migrations failed: type "no_such_type" does not exist' },
    });
    // The pending migrations run in one transaction: the schema it created was rolled back.
    expect(await schemaExists("plugin_broken")).toBe(false);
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
    expect(error).toMatchObject({ _tag: "ReplaceFailed", reason: "v2 cannot start", restored: true });
    // Migrations are forward only: the previous version must, and does, run on the new schema.
    expect(await Effect.runPromise(manager.status("notes"))).toMatchObject({ name: "notes", state: "enabled" });
    expect(await appliedMigrations("plugin_notes")).toHaveLength(2);
    expect(await columnsOfNotes()).toEqual(["id", "body", "pinned"]);
    await Effect.runPromise(manager.disableAll);
  });
});

describe("plugin database", () => {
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
