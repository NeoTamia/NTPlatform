import { describe, expect, test } from "bun:test";
import {
  MigrationFailed,
  MigrationLocked,
  PluginMigrator,
  makePluginManager,
  type PluginManagerShape,
  type PluginMigratorShape,
  type PluginState,
} from "@neotamia/ntplatform-core";
import { definePlugin, type Logger } from "@neotamia/ntplatform-sdk";
import { Duration, Effect, Fiber } from "effect";

const migrations = "/plugins/notes/migrations";
const migrationsV2 = "/plugins/notes-v2/migrations";

/** Log lines of every plugin, as `level message`. */
function recorder() {
  const lines: string[] = [];
  const log: Logger = {
    info: message => lines.push(`info ${message}`),
    warn: message => lines.push(`warn ${message}`),
    error: message => lines.push(`error ${message}`),
  };
  return { lines, log };
}

/** A manager whose migrator, if any, can look at the manager while it migrates. */
async function managerWith(
  migrator?: (manager: () => PluginManagerShape) => PluginMigratorShape,
  log: Logger = recorder().log
) {
  const make = makePluginManager({ logger: () => log, migrationTimeout: "50 millis" });
  let manager: PluginManagerShape | undefined;
  const current = () => {
    if (!manager) throw new Error("the manager is not made yet");
    return manager;
  };
  manager = await Effect.runPromise(
    migrator ? make.pipe(Effect.provideService(PluginMigrator, migrator(current))) : make
  );
  return manager;
}

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
const notes = (name = "Notes", folder = migrations) => definePlugin({ id: "notes", name, migrations: folder });

/** A migrator whose runs take `millis`, then fail when `fails` says so. Records each run. */
function slowMigrator(millis: (folder: string) => number, fails: (folder: string) => boolean = () => false) {
  const runs: string[] = [];
  const finished: string[] = [];
  const migrator: PluginMigratorShape = {
    migrate: ({ pluginId, folder }) =>
      Effect.sync(() => runs.push(folder)).pipe(
        Effect.andThen(Effect.sleep(Duration.millis(millis(folder)))),
        Effect.andThen(Effect.sync(() => finished.push(folder))),
        Effect.andThen(
          fails(folder) ? Effect.fail(new MigrationFailed({ pluginId, cause: new Error("syntax error") })) : Effect.void
        )
      ),
  };
  return { runs, finished, migrator };
}

describe("migrations", () => {
  test("runs the migrations in the migrating state, then enables the plugin", async () => {
    const events: string[] = [];
    const seen: PluginState[] = [];
    const manager = await managerWith(self => ({
      migrate: ({ pluginId, folder }) =>
        Effect.gen(function* () {
          seen.push((yield* self().status(pluginId)).state);
          events.push(`migrate ${folder}`);
        }).pipe(Effect.orDie),
    }));
    const plugin = definePlugin({
      id: "notes",
      name: "Notes",
      migrations,
      enable: Effect.sync(() => void events.push("enable")),
    });
    await run(manager.register(plugin));
    expect(await run(manager.enable("notes"))).toMatchObject({ state: "enabled" });
    expect(seen).toEqual(["migrating"]);
    expect(events).toEqual([`migrate ${migrations}`, "enable"]);
  });

  test("cancels a migration when shutdown starts before its cleanup is registered", async () => {
    let committed = false;
    const manager = await managerWith(self => ({
      get migrate() {
        // Read after the manager's last halting check, but before startCleanup records the run.
        Effect.runSync(self().halt);
        return () => Effect.sleep("10 millis").pipe(Effect.andThen(Effect.sync(() => (committed = true))));
      },
    }));
    await run(manager.register(notes()));
    expect(await run(manager.enable("notes"))).toMatchObject({
      state: "failed",
      failure: { reason: "interrupted" },
    });
    await Bun.sleep(30);
    await run(manager.close);
    expect(committed).toBe(false);
  });

  test("a disableAll in that window leaves no migration record behind: retryFailed re-enables the plugin", async () => {
    let calls = 0;
    let stopper: Fiber.Fiber<void, never> | undefined;
    const manager = await managerWith(self => ({
      get migrate() {
        calls++;
        if (calls > 1) return () => Effect.void;
        // Read after the manager's last halting check, but before startCleanup records the run:
        // a disableAll, whose shutdown starts before it takes the operation lock.
        stopper = Effect.runFork(self().disableAll);
        return () => Effect.sleep("10 millis");
      },
    }));
    await run(manager.register(notes()));
    await run(manager.register(definePlugin({ id: "other", name: "Other" })));
    expect(await run(manager.enable("notes"))).toMatchObject({
      state: "failed",
      failure: { reason: "interrupted" },
    });
    // The disableAll has returned: its shutdown is over and the manager runs again.
    const started = stopper;
    if (!started) throw new Error("the migrate getter never ran");
    await run(Fiber.await(started));
    // The host runs again, so a retry is allowed. It must not skip the plugin: no migration of
    // its still runs here, the interrupted run's record having gone with its fiber.
    await run(manager.enable("other"));
    expect(await run(manager.retryFailed())).toEqual(["notes"]);
    expect(await run(manager.status("notes"))).toMatchObject({ state: "enabled" });
    await run(manager.close);
  });

  test("a failed migration leaves the plugin failed without enabling it", async () => {
    let enabled = false;
    const manager = await managerWith(() => ({
      migrate: ({ pluginId }) => Effect.fail(new MigrationFailed({ pluginId, cause: new Error("syntax error") })),
    }));
    const plugin = definePlugin({
      id: "notes",
      name: "Notes",
      migrations,
      enable: Effect.sync(() => (enabled = true)),
    });
    await run(manager.register(plugin));
    expect(await run(manager.enable("notes"))).toMatchObject({
      state: "failed",
      failure: { reason: "migration", message: "migrations failed", errorType: "MigrationFailed" },
    });
    expect(enabled).toBe(false);
  });

  test("a failed migration names the SQLSTATE of the database's answer, and only one", async () => {
    const states = new Map([
      ["coded", "42704"],
      ["odd", "/run/secrets/token-XYZ"],
    ]);
    const manager = await managerWith(() => ({
      migrate: ({ pluginId }) =>
        Effect.fail(new MigrationFailed({ pluginId, cause: new Error("x"), sqlState: states.get(pluginId) ?? "" })),
    }));
    await run(Effect.forEach(states.keys(), id => manager.register(definePlugin({ id, name: id, migrations }))));
    expect(await run(manager.enable("coded"))).toMatchObject({
      failure: { reason: "migration", message: "migrations failed (42704)", errorType: "MigrationFailed" },
    });
    expect(await run(manager.enable("odd"))).toMatchObject({
      failure: { reason: "migration", message: "migrations failed", errorType: "MigrationFailed" },
    });
  });

  test("a plugin with migrations fails when the host has no migrator", async () => {
    const manager = await managerWith();
    await run(manager.register(notes()));
    expect(await run(manager.enable("notes"))).toMatchObject({
      state: "failed",
      failure: { reason: "migration", message: "declares migrations, but the host has no migrator" },
    });
  });

  test("register refuses an id too long for a schema name when the plugin has migrations", async () => {
    const manager = await managerWith();
    // 60 characters: a valid plugin id, but `plugin_` + 60 is over the 63 bytes of an identifier.
    const id = `a${"b".repeat(59)}`;
    const plugin = { ...definePlugin({ id, name: "Long" }), migrations };
    expect(await run(Effect.flip(manager.register(plugin)))).toMatchObject({
      _tag: "InvalidPlugin",
      reason: "the id is too long for the plugin's database schema",
    });
    expect(await run(manager.register(definePlugin({ id, name: "Long without migrations" })))).toMatchObject({
      state: "registered",
    });
  });
});

describe("migrations that outlive their wait", () => {
  test("they fail the plugin as pending, finish, log it, and enableAll retries the plugin", async () => {
    const { lines, log } = recorder();
    let slowRuns = 0;
    const slow = slowMigrator(folder => (folder === migrations && slowRuns++ === 0 ? 100 : 0));
    const manager = await managerWith(() => slow.migrator, log);
    await run(manager.register(notes()));
    expect(await run(manager.enable("notes"))).toMatchObject({
      state: "failed",
      failure: { reason: "pending", message: "migrations did not finish within 50ms" },
    });
    await Bun.sleep(120);
    // Never cut halfway: the run completed, and its outcome reached the log.
    expect(slow.finished).toEqual([migrations]);
    expect(lines).toContain("info plugin migrations finished in the background");
    await run(manager.enableAll);
    expect(await run(manager.status("notes"))).toMatchObject({ state: "enabled" });
  });

  test("a failure in the background is logged too", async () => {
    const { lines, log } = recorder();
    const slow = slowMigrator(
      () => 100,
      () => true
    );
    const manager = await managerWith(() => slow.migrator, log);
    await run(manager.register(notes()));
    await run(manager.enable("notes"));
    await Bun.sleep(120);
    expect(lines).toContain("error plugin migrations failed in the background");
  });

  test("an interrupted caller leaves the plugin interrupted, and enableAll starts it", async () => {
    let first = true;
    const slow = slowMigrator(() => {
      const millis = first ? 30 : 0;
      first = false;
      return millis;
    });
    const manager = await managerWith(() => slow.migrator);
    await run(manager.register(notes()));
    const caller = Effect.runFork(manager.enable("notes"));
    await Bun.sleep(10);
    expect(await run(manager.status("notes"))).toMatchObject({ state: "migrating" });
    await run(Fiber.interrupt(caller));
    expect(await run(manager.status("notes"))).toMatchObject({ state: "failed", failure: { reason: "interrupted" } });
    await run(manager.enableAll);
    expect(await run(manager.status("notes"))).toMatchObject({ state: "enabled" });
    // The interrupted run finished before the retry started its own.
    expect(slow.finished).toEqual([migrations, migrations]);
  });

  test("unregister does not wait for them, close cancels them and waits for the cancellation", async () => {
    const { lines, log } = recorder();
    const slow = slowMigrator(() => 100);
    const manager = await managerWith(() => slow.migrator, log);
    await run(manager.register(notes()));
    await run(manager.enable("notes"));
    await run(manager.unregister("notes"));
    expect(await run(manager.list)).toEqual([]);
    expect(slow.finished).toEqual([]);
    await run(manager.close);
    expect(slow.finished).toEqual([]);
    expect(lines).toContain("info plugin migrations cancelled");
  });

  test("a host still migrating elsewhere fails the plugin as locked, which enableAll retries", async () => {
    let locked = true;
    const manager = await managerWith(() => ({
      migrate: ({ pluginId }) =>
        locked ? Effect.fail(new MigrationLocked({ pluginId, waited: Duration.millis(25) })) : Effect.void,
    }));
    await run(manager.register(notes()));
    expect(await run(manager.enable("notes"))).toMatchObject({
      state: "failed",
      failure: {
        reason: "locked",
        message: "another host was still migrating the plugin after 25ms; it is retried later",
      },
    });
    locked = false;
    await run(manager.enableAll);
    expect(await run(manager.status("notes"))).toMatchObject({ state: "enabled" });
  });
});

describe("replace", () => {
  test("runs the new version's migrations before its enable", async () => {
    const folders: string[] = [];
    const manager = await managerWith(() => ({ migrate: ({ folder }) => Effect.sync(() => folders.push(folder)) }));
    await run(manager.register(notes()));
    await run(manager.enable("notes"));
    expect(await run(manager.replace("notes", notes("Notes v2", migrationsV2)))).toMatchObject({ state: "enabled" });
    expect(folders).toEqual([migrations, migrationsV2]);
  });

  test("a replacement whose migrations fail rolls back without migrating again", async () => {
    const slow = slowMigrator(
      () => 0,
      folder => folder === migrationsV2
    );
    const manager = await managerWith(() => slow.migrator);
    await run(manager.register(notes()));
    await run(manager.enable("notes"));
    const error = await run(Effect.flip(manager.replace("notes", notes("Notes v2", migrationsV2))));
    expect(error).toMatchObject({
      _tag: "ReplaceFailed",
      reason: "migrations failed",
      restored: true,
      current: "previous",
      failure: "migration",
      errorType: "MigrationFailed",
    });
    expect(await run(manager.status("notes"))).toEqual({ id: "notes", name: "Notes", state: "enabled" });
    expect(slow.runs).toEqual([migrations, migrationsV2]);
  });

  test("waits for new migrations that outlive the timeout, then runs the new version", async () => {
    const slow = slowMigrator(folder => (folder === migrationsV2 ? 80 : 0));
    const manager = await managerWith(() => slow.migrator);
    await run(manager.register(notes()));
    await run(manager.enable("notes"));
    expect(await run(manager.replace("notes", notes("Notes v2", migrationsV2)))).toEqual({
      id: "notes",
      name: "Notes v2",
      state: "enabled",
    });
    expect(slow.runs).toEqual([migrations, migrationsV2]);
  });

  test("restores the previous version when slow new migrations fail", async () => {
    const slow = slowMigrator(
      folder => (folder === migrationsV2 ? 80 : 0),
      folder => folder === migrationsV2
    );
    const manager = await managerWith(() => slow.migrator);
    await run(manager.register(notes()));
    await run(manager.enable("notes"));
    const error = await run(Effect.flip(manager.replace("notes", notes("Notes v2", migrationsV2))));
    expect(error).toMatchObject({ _tag: "ReplaceFailed", reason: "migrations failed", restored: true });
    expect(await run(manager.status("notes"))).toEqual({ id: "notes", name: "Notes", state: "enabled" });
  });

  test("keeps the new version, pending, when its migrations outlive the second wait too", async () => {
    let v2Runs = 0;
    // Only the first run of the new migrations is slow: the retry finds them applied.
    const slow = slowMigrator(folder => (folder === migrationsV2 && v2Runs++ === 0 ? 200 : 0));
    const manager = await managerWith(() => slow.migrator);
    await run(manager.register(notes()));
    await run(manager.enable("notes"));
    const error = await run(Effect.flip(manager.replace("notes", notes("Notes v2", migrationsV2))));
    expect(error).toMatchObject({
      _tag: "ReplaceFailed",
      reason: "migrations of the new version did not finish within 100ms",
      restored: false,
      current: "new",
      failure: "pending",
    });
    expect(await run(manager.status("notes"))).toMatchObject({
      name: "Notes v2",
      state: "failed",
      failure: { reason: "pending" },
    });
    await Bun.sleep(150);
    await run(manager.enableAll);
    expect(await run(manager.status("notes"))).toMatchObject({ name: "Notes v2", state: "enabled" });
  });
});
