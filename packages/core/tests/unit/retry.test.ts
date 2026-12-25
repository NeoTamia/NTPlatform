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
import { Clock, Deferred, Duration, Effect, Exit, Fiber, Logger as EffectLogger, Scope } from "effect";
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
  test("starts a plugin another host's migrations held back, waiting longer after each failure", async () => {
    const { state: lock, migrator } = lockable();
    await withRetry(migrator, manager =>
      Effect.gen(function* () {
        expect(yield* manager.status("notes")).toMatchObject({ state: "failed", failure: { reason: "locked" } });
        yield* TestClock.adjust("30 seconds");
        // Still locked: retried, failed again. The next retry waits twice as long.
        expect(lock.runs).toBe(2);
        lock.locked = false;
        yield* TestClock.adjust("59 seconds");
        expect(yield* state(manager)).toBe("failed");
        expect(lock.runs).toBe(2);
        yield* TestClock.adjust("1 second");
        expect(yield* state(manager)).toBe("enabled");
        expect(lock.runs).toBe(3);
      })
    );
  });

  test("starts the backoff over once the plugin was disabled", async () => {
    const { state: lock, migrator } = lockable();
    await withRetry(migrator, manager =>
      Effect.gen(function* () {
        // Fails at boot, then at the retries of 30 s, 1 min 30 and 3 min 30.
        yield* TestClock.adjust("210 seconds");
        expect(lock.runs).toBe(4);
        yield* manager.disable("notes");
        yield* manager.enable("notes");
        expect(lock.runs).toBe(5);
        // Retried 30 seconds after this failure, not 4 minutes.
        yield* TestClock.adjust("30 seconds");
        expect(lock.runs).toBe(6);
      })
    );
  });

  test("waits at most the longest interval between two retries", async () => {
    const { state: lock, migrator } = lockable();
    await withRetry(migrator, () =>
      Effect.gen(function* () {
        // Retries at 30 s, 1 min 30, 3 min 30, 7 min 30 and 15 min 30, then 10 min later (not 16).
        yield* TestClock.adjust("15 minutes");
        expect(lock.runs).toBe(5);
        yield* TestClock.adjust("150 seconds");
        expect(lock.runs).toBe(6);
        yield* TestClock.adjust("10 minutes");
        expect(lock.runs).toBe(7);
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

  test("starts nothing once the plugins are stopping, until they are enabled again", async () => {
    const { state: lock, migrator } = lockable();
    await withRetry(migrator, manager =>
      Effect.gen(function* () {
        lock.locked = false;
        yield* manager.disableAll;
        yield* TestClock.adjust("5 minutes");
        expect(yield* manager.retryFailed()).toEqual([]);
        expect(lock.runs).toBe(1);
        expect(yield* state(manager)).toBe("failed");
        yield* manager.enableAll;
        expect(yield* state(manager)).toBe("enabled");
      })
    );
  });

  test("an automatic enable after a stop starts nothing, and the retries stay off", async () => {
    const { state: lock, migrator } = lockable();
    await withRetry(migrator, manager =>
      Effect.gen(function* () {
        lock.locked = false;
        yield* manager.disableAll;
        // The plugin loader's start of a new version, for instance.
        expect(yield* manager.enable("notes", { unlessDisabled: true })).toMatchObject({ state: "failed" });
        yield* TestClock.adjust("5 minutes");
        expect(lock.runs).toBe(1);
        expect(yield* state(manager)).toBe("failed");
      })
    );
  });

  test("retries again once the plugins are enabled again after a stop", async () => {
    const { state: lock, migrator } = lockable();
    await withRetry(migrator, manager =>
      Effect.gen(function* () {
        yield* manager.disableAll;
        // Still locked: enableAll fails it again, and the retries resume.
        yield* manager.enableAll;
        expect(lock.runs).toBe(2);
        yield* TestClock.adjust("30 seconds");
        expect(lock.runs).toBe(3);
      })
    );
  });

  test("retries again once a plugin is enabled by hand after a stop", async () => {
    const { state: lock, migrator } = lockable();
    await withRetry(migrator, manager =>
      Effect.gen(function* () {
        yield* manager.disableAll;
        yield* manager.enable("notes");
        expect(lock.runs).toBe(2);
        yield* TestClock.adjust("30 seconds");
        expect(lock.runs).toBe(3);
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

describe("retries and migrations", () => {
  test("leaves a plugin whose migrations still run on this host until they end, and says so once", async () => {
    let runs = 0;
    const warnings: string[] = [];
    const recorder: Logger = { ...silent, warn: message => void warnings.push(message) };
    const migrator = PluginMigrator.of({
      migrate: () =>
        Effect.andThen(
          Effect.sync(() => runs++),
          runs === 0 ? Effect.sleep("5 minutes") : Effect.void
        ),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const manager = yield* makePluginManager({ logger: () => recorder, migrationTimeout: "1 minute" }).pipe(
          Effect.provideService(PluginMigrator, migrator)
        );
        yield* manager.register(notes);
        const boot = yield* Effect.forkChild(manager.enableAll);
        yield* TestClock.adjust("1 minute");
        yield* Fiber.join(boot);
        expect(yield* manager.status("notes")).toMatchObject({ state: "failed", failure: { reason: "pending" } });
        const retry = yield* Effect.forkChild(manager.retryFailed());
        // Past the release wait a retry would spend on the running migrations before starting them again.
        yield* TestClock.adjust("11 seconds");
        expect(yield* Fiber.join(retry)).toEqual([]);
        expect(yield* manager.retryFailed()).toEqual([]);
        expect(runs).toBe(1);
        expect(warnings).toEqual(["plugin not retried while its migrations still run on this host"]);
        yield* TestClock.adjust("4 minutes");
        expect(yield* manager.retryFailed()).toEqual(["notes"]);
        expect(yield* state(manager)).toBe("enabled");
        expect(runs).toBe(2);
      }).pipe(Effect.orDie, Effect.provide(TestClock.layer()))
    );
  });

  test("an unrelated disable waits for a retry held by another host's lock only briefly", async () => {
    // Waits for the lock half of the time it is given, like the Drizzle migrator, then gives up.
    const migrator = PluginMigrator.of({
      migrate: ({ pluginId, timeout }) =>
        Effect.andThen(
          Effect.sleep(Duration.divideUnsafe(timeout, 2)),
          Effect.fail(new MigrationLocked({ pluginId, waited: Duration.divideUnsafe(timeout, 2) }))
        ),
    });
    const other = definePlugin({ id: "other", name: "Other" });
    await Effect.runPromise(
      Effect.gen(function* () {
        const manager = yield* makePluginManager({ logger: () => silent }).pipe(
          Effect.provideService(PluginMigrator, migrator)
        );
        yield* manager.register(notes);
        yield* manager.register(other);
        const boot = yield* Effect.forkChild(manager.enableAll);
        yield* TestClock.adjust("150 seconds");
        yield* Fiber.join(boot);
        const retry = yield* Effect.forkChild(manager.retryFailed());
        yield* Effect.yieldNow;
        const disable = yield* Effect.forkChild(manager.disable("other"));
        yield* TestClock.adjust("5 seconds");
        yield* Effect.yieldNow;
        expect(disable.pollUnsafe()).toBeDefined();
        expect(yield* state(manager, "other")).toBe("disabled");
        expect(yield* Fiber.join(retry)).toEqual(["notes"]);
      }).pipe(Effect.orDie, Effect.provide(TestClock.layer()))
    );
  });
});

test("ages failures by the monotonic clock, not the wall clock", async () => {
  const { state: lock, migrator } = lockable();
  const time = { wall: 10 * 3_600_000, monotonic: 0 };
  const clock: Clock.Clock = {
    currentTimeMillisUnsafe: () => time.wall,
    currentTimeMillis: Effect.sync(() => time.wall),
    currentTimeNanosUnsafe: () => BigInt(time.wall) * 1_000_000n,
    currentTimeNanos: Effect.sync(() => BigInt(time.wall) * 1_000_000n),
    monotonicTimeNanosUnsafe: () => BigInt(time.monotonic) * 1_000_000n,
    monotonicTimeNanos: Effect.sync(() => BigInt(time.monotonic) * 1_000_000n),
    sleep: () => Effect.never,
  };
  await Effect.runPromise(
    Effect.gen(function* () {
      const manager = yield* makePluginManager({ logger: () => silent }).pipe(
        Effect.provideService(PluginMigrator, migrator)
      );
      yield* manager.register(notes);
      yield* manager.enableAll;
      lock.locked = false;
      // The wall clock is set back an hour while 31 seconds pass.
      time.wall -= 3_600_000;
      time.monotonic += 31_000;
      expect(yield* manager.retryFailed({ olderThan: "30 seconds" })).toEqual(["notes"]);
    }).pipe(Effect.orDie, Effect.provideService(Clock.Clock, clock))
  );
});

test("logs a check that dies and goes on with the next ones", async () => {
  let checks = 0;
  const logged: unknown[] = [];
  const manager = Effect.runSync(makePluginManager({ logger: () => silent }));
  const dying: PluginManagerShape = {
    ...manager,
    retryFailed: () => Effect.suspend(() => (++checks === 1 ? Effect.die(new Error("boom")) : Effect.succeed([]))),
  };
  const logger = EffectLogger.make(({ message }) => void logged.push(message));
  await Effect.runPromise(
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      yield* retryFailedPlugins({ interval: "30 seconds" }).pipe(
        Effect.provideService(PluginManager, dying),
        Scope.provide(scope)
      );
      yield* TestClock.adjust("1 minute");
      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.provide(TestClock.layer()), Effect.provide(EffectLogger.layer([logger])))
  );
  expect(checks).toBe(3);
  expect(JSON.stringify(logged)).toContain("plugin retry check failed");
});

describe("retries racing an admin", () => {
  test("a disable queued behind a running retry wins, and later checks leave the plugin off", async () => {
    const release = Effect.runSync(Deferred.make<void>());
    let runs = 0;
    const migrator = PluginMigrator.of({
      migrate: ({ pluginId }) =>
        Effect.suspend(() => {
          runs++;
          const locked = Effect.fail(new MigrationLocked({ pluginId, waited: Duration.seconds(1) }));
          // The first retry waits for the lock until the test lets it go, and fails anyway.
          return runs === 2 ? Effect.andThen(Deferred.await(release), locked) : locked;
        }),
    });
    await withRetry(migrator, manager =>
      Effect.gen(function* () {
        yield* TestClock.adjust("30 seconds");
        expect(runs).toBe(2);
        const disable = yield* Effect.forkChild(manager.disable("notes"));
        yield* Effect.yieldNow;
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(disable);
        expect(yield* state(manager)).toBe("disabled");
        yield* TestClock.adjust("30 minutes");
        expect(runs).toBe(2);
        expect(yield* state(manager)).toBe("disabled");
      })
    );
  });

  test("a retry queued behind a disable checks the plugin again once it runs", async () => {
    const { state: lock, migrator } = lockable();
    const release = Effect.runSync(Deferred.make<void>());
    const slow = definePlugin({ id: "slow", name: "Slow", enable: Deferred.await(release) });
    await Effect.runPromise(
      Effect.gen(function* () {
        const manager = yield* makePluginManager({ logger: () => silent }).pipe(
          Effect.provideService(PluginMigrator, migrator)
        );
        yield* manager.register(notes);
        yield* manager.enable("notes");
        yield* manager.register(slow);
        // Holds the manager: the disable, then the retry, wait in that order.
        const holding = yield* Effect.forkChild(manager.enable("slow"));
        yield* Effect.yieldNow;
        const disable = yield* Effect.forkChild(manager.disable("notes"));
        yield* Effect.yieldNow;
        const retry = yield* Effect.forkChild(manager.retryFailed());
        yield* Effect.yieldNow;
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(holding);
        yield* Fiber.join(disable);
        expect(yield* Fiber.join(retry)).toEqual([]);
        expect(yield* state(manager)).toBe("disabled");
        expect(lock.runs).toBe(1);
      }).pipe(Effect.orDie)
    );
  });
});

test("keeps retrying with no wait after more than a thousand failed retries", async () => {
  const { state: lock, migrator } = lockable();
  await Effect.runPromise(
    Effect.gen(function* () {
      const manager = yield* makePluginManager({ logger: () => silent }).pipe(
        Effect.provideService(PluginMigrator, migrator)
      );
      yield* manager.register(notes);
      yield* manager.enable("notes");
      const retry = manager.retryFailed({ olderThan: 0, backoff: { max: "1 minute" } });
      yield* Effect.repeat(retry, { times: 1100 });
      expect(lock.runs).toBe(1102);
    }).pipe(Effect.orDie)
  );
});

test("checks every second when given a zero interval", async () => {
  let checks = 0;
  const manager = Effect.runSync(makePluginManager({ logger: () => silent }));
  const counting: PluginManagerShape = { ...manager, retryFailed: () => Effect.sync(() => (checks++, [])) };
  await Effect.runPromise(
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      yield* retryFailedPlugins({ interval: 0 }).pipe(
        Effect.provideService(PluginManager, counting),
        Scope.provide(scope)
      );
      yield* TestClock.adjust("3 seconds");
      yield* Scope.close(scope, Exit.void);
    }).pipe(Effect.provide(TestClock.layer()))
  );
  expect(checks).toBe(4);
});
