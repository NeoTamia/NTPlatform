import { describe, expect, test } from "bun:test";
import {
  MigrationLocked,
  PluginManager,
  PluginMigrator,
  makePluginManager,
  retryFailedPlugins,
  type PluginManagerShape,
} from "@neotamia/ntplatform-core";
import { definePlugin, type Logger } from "@neotamia/ntplatform-sdk";
import { Duration, Effect, Exit, Scope } from "effect";
import { TestClock } from "effect/testing";

const silent: Logger = { info() {}, warn() {}, error() {} };

/** A migrator that another host keeps locked while `locked` holds. Counts the runs. */
function lockable() {
  const state = { locked: true, runs: 0 };
  const migrator = PluginMigrator.of({
    migrate: ({ pluginId }) =>
      Effect.suspend(() => {
        state.runs++;
        return state.locked ? Effect.fail(new MigrationLocked({ pluginId, waited: Duration.seconds(1) })) : Effect.void;
      }),
  });
  return { state, migrator };
}

const notes = definePlugin({ id: "notes", name: "Notes", migrations: "/plugins/notes/migrations" });

/**
 * Runs `body` on the test clock with a manager whose migrator is `migrator`, `notes` registered
 * and enabled once (it fails as `locked` while the migrator is), and the periodic retry running in
 * `scope` every 30 seconds.
 */
const withRetry = (
  migrator: ReturnType<typeof lockable>["migrator"],
  body: (manager: PluginManagerShape, scope: Scope.Closeable) => Effect.Effect<void, unknown>
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const manager = yield* makePluginManager({ logger: () => silent }).pipe(
        Effect.provideService(PluginMigrator, migrator)
      );
      yield* manager.register(notes);
      yield* manager.enableAll;
      const scope = yield* Scope.make();
      yield* retryFailedPlugins({ interval: "30 seconds" }).pipe(
        Effect.provideService(PluginManager, manager),
        Scope.provide(scope)
      );
      yield* body(manager, scope);
      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.orDie, Effect.provide(TestClock.layer()))
  );

const state = (manager: PluginManagerShape, id = "notes") =>
  Effect.map(manager.status(id), status => status.state).pipe(Effect.orDie);

describe("periodic retry", () => {
  test("starts a plugin another host's migrations held back, once its failure is an interval old", async () => {
    const { state: lock, migrator } = lockable();
    await withRetry(migrator, manager =>
      Effect.gen(function* () {
        expect(yield* manager.status("notes")).toMatchObject({ state: "failed", failure: { reason: "locked" } });
        yield* TestClock.adjust("30 seconds");
        // Still locked: retried, failed again.
        expect(lock.runs).toBe(2);
        lock.locked = false;
        yield* TestClock.adjust("29 seconds");
        expect(yield* state(manager)).toBe("failed");
        yield* TestClock.adjust("1 second");
        expect(yield* state(manager)).toBe("enabled");
        expect(lock.runs).toBe(3);
      })
    );
  });

  test("never starts a plugin disabled by hand", async () => {
    const { state: lock, migrator } = lockable();
    await withRetry(migrator, manager =>
      Effect.gen(function* () {
        lock.locked = false;
        yield* manager.disable("notes");
        yield* TestClock.adjust("5 minutes");
        expect(yield* state(manager)).toBe("disabled");
        expect(lock.runs).toBe(1);
      })
    );
  });

  test("leaves a failure someone just retried for another interval", async () => {
    const { state: lock, migrator } = lockable();
    await withRetry(migrator, manager =>
      Effect.gen(function* () {
        yield* TestClock.adjust("20 seconds");
        // An admin retries it by hand, and it fails again.
        yield* manager.enable("notes");
        expect(lock.runs).toBe(2);
        yield* TestClock.adjust("10 seconds");
        expect(lock.runs).toBe(2);
        yield* TestClock.adjust("30 seconds");
        expect(lock.runs).toBe(3);
      })
    );
  });

  test("retries only failures that may pass, and enables nothing else", async () => {
    const { migrator } = lockable();
    const broken = definePlugin({ id: "broken", name: "Broken", enable: Effect.die(new Error("boom")) });
    const later = definePlugin({ id: "later", name: "Later" });
    await withRetry(migrator, manager =>
      Effect.gen(function* () {
        yield* manager.register(broken);
        yield* manager.enable("broken");
        yield* manager.register(later);
        yield* TestClock.adjust("2 minutes");
        expect(yield* manager.status("broken")).toMatchObject({ state: "failed", failure: { reason: "error" } });
        expect(yield* state(manager, "later")).toBe("registered");
      })
    );
  });

  test("stops once its scope is closed", async () => {
    const { state: lock, migrator } = lockable();
    await withRetry(migrator, (manager, scope) =>
      Effect.gen(function* () {
        lock.locked = false;
        yield* Scope.close(scope, Exit.void);
        yield* TestClock.adjust("5 minutes");
        expect(yield* state(manager)).toBe("failed");
        expect(lock.runs).toBe(1);
      })
    );
  });

  test("does nothing once the manager is closed", async () => {
    const { state: lock, migrator } = lockable();
    await withRetry(migrator, manager =>
      Effect.gen(function* () {
        lock.locked = false;
        yield* manager.close;
        expect(yield* manager.retryFailed()).toEqual([]);
        yield* TestClock.adjust("5 minutes");
        expect(lock.runs).toBe(1);
      })
    );
  });
});

describe("retryFailed", () => {
  test("retries the plugins asked for only, and returns them", async () => {
    const { state: lock, migrator } = lockable();
    const other = definePlugin({ id: "other", name: "Other", migrations: "/plugins/other/migrations" });
    await Effect.runPromise(
      Effect.gen(function* () {
        const manager = yield* makePluginManager({ logger: () => silent }).pipe(
          Effect.provideService(PluginMigrator, migrator)
        );
        yield* manager.register(notes);
        yield* manager.register(other);
        yield* manager.enableAll;
        lock.locked = false;
        expect(yield* manager.retryFailed({ ids: ["other"] })).toEqual(["other"]);
        expect(yield* state(manager, "other")).toBe("enabled");
        expect(yield* state(manager)).toBe("failed");
      }).pipe(Effect.orDie)
    );
  });
});
