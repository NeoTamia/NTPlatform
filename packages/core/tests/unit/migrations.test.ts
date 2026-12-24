import { describe, expect, test } from "bun:test";
import {
  MigrationFailed,
  PluginMigrator,
  makePluginManager,
  type PluginManagerShape,
  type PluginMigratorShape,
  type PluginState,
} from "@neotamia/ntplatform-core";
import { definePlugin, type Logger } from "@neotamia/ntplatform-sdk";
import { Effect } from "effect";

const silent: Logger = { info() {}, warn() {}, error() {} };

const migrations = "/plugins/notes/migrations";

/** A manager whose migrator, if any, can look at the manager while it migrates. */
async function managerWith(migrator?: (manager: () => PluginManagerShape) => PluginMigratorShape) {
  const make = makePluginManager({ logger: () => silent, migrationTimeout: "50 millis" });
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
    await Effect.runPromise(manager.register(plugin));
    expect(await Effect.runPromise(manager.enable("notes"))).toMatchObject({ state: "enabled" });
    expect(seen).toEqual(["migrating"]);
    expect(events).toEqual([`migrate ${migrations}`, "enable"]);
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
    await Effect.runPromise(manager.register(plugin));
    expect(await Effect.runPromise(manager.enable("notes"))).toMatchObject({
      state: "failed",
      failure: { reason: "migration", message: "migrations failed: syntax error" },
    });
    expect(enabled).toBe(false);
  });

  test("slow migrations fail the plugin on timeout but are never cut halfway", async () => {
    let finished = false;
    let slow = true;
    const manager = await managerWith(() => ({
      migrate: () =>
        Effect.sleep(slow ? "100 millis" : "0 millis").pipe(Effect.andThen(Effect.sync(() => (finished = true)))),
    }));
    await Effect.runPromise(manager.register(definePlugin({ id: "notes", name: "Notes", migrations })));
    expect(await Effect.runPromise(manager.enable("notes"))).toMatchObject({
      state: "failed",
      failure: { reason: "timeout", message: "migrations did not finish within 50ms" },
    });
    slow = false;
    // The next enable waits for the migrations still running, which complete.
    expect(await Effect.runPromise(manager.enable("notes"))).toMatchObject({ state: "enabled" });
    expect(finished).toBe(true);
  });

  test("a plugin with migrations fails when the host has no migrator", async () => {
    const manager = await managerWith();
    await Effect.runPromise(manager.register(definePlugin({ id: "notes", name: "Notes", migrations })));
    expect(await Effect.runPromise(manager.enable("notes"))).toMatchObject({
      state: "failed",
      failure: { reason: "migration", message: "declares migrations, but the host has no migrator" },
    });
  });

  test("replace runs the new version's migrations before its enable", async () => {
    const folders: string[] = [];
    const manager = await managerWith(() => ({ migrate: ({ folder }) => Effect.sync(() => folders.push(folder)) }));
    await Effect.runPromise(manager.register(definePlugin({ id: "notes", name: "Notes", migrations })));
    await Effect.runPromise(manager.enable("notes"));
    const upgraded = definePlugin({ id: "notes", name: "Notes", migrations: "/plugins/notes-v2/migrations" });
    expect(await Effect.runPromise(manager.replace("notes", upgraded))).toMatchObject({ state: "enabled" });
    expect(folders).toEqual([migrations, "/plugins/notes-v2/migrations"]);
  });

  test("a replacement whose migrations fail rolls back without migrating again", async () => {
    const broken = "/plugins/notes-v2/migrations";
    const folders: string[] = [];
    const manager = await managerWith(() => ({
      migrate: ({ pluginId, folder }) =>
        Effect.sync(() => folders.push(folder)).pipe(
          Effect.andThen(
            folder === broken
              ? Effect.fail(new MigrationFailed({ pluginId, cause: new Error("syntax error") }))
              : Effect.void
          )
        ),
    }));
    await Effect.runPromise(manager.register(definePlugin({ id: "notes", name: "Notes", migrations })));
    await Effect.runPromise(manager.enable("notes"));
    const error = await Effect.runPromise(
      Effect.flip(manager.replace("notes", definePlugin({ id: "notes", name: "Notes v2", migrations: broken })))
    );
    expect(error).toMatchObject({ _tag: "ReplaceFailed", reason: "migrations failed: syntax error", restored: true });
    expect(await Effect.runPromise(manager.status("notes"))).toEqual({ id: "notes", name: "Notes", state: "enabled" });
    expect(folders).toEqual([migrations, broken]);
  });
});
