import { describe, expect, test } from "bun:test";
import {
  MigrationLocked,
  PluginMigrator,
  makePluginManager,
  type PluginManagerOptions,
  type PluginManagerShape,
  type PluginMigratorShape,
} from "@neotamia/ntplatform-core";
import { definePlugin, type Logger, type PluginDefinition } from "@neotamia/ntplatform-sdk";
import { Clock, Context, Duration, Effect, Exit, Fiber } from "effect";
import { TestClock } from "effect/testing";

const silent: Logger = { info() {}, warn() {}, error() {} };
const migrations = "/plugins/notes/migrations";

/** Runs `body` on the test clock, against a manager with `plugins` registered. */
function onTestClock(
  plugins: readonly PluginDefinition[],
  options: PluginManagerOptions & { readonly migrator?: PluginMigratorShape },
  body: (manager: PluginManagerShape) => Effect.Effect<void, unknown>
): Promise<void> {
  const { migrator, ...managerOptions } = options;
  const make = makePluginManager({ logger: () => silent, ...managerOptions });
  return Effect.runPromise(
    Effect.gen(function* () {
      const manager = yield* migrator ? make.pipe(Effect.provideService(PluginMigrator, migrator)) : make;
      yield* Effect.forEach(plugins, manager.register, { discard: true });
      yield* body(manager);
    }).pipe(Effect.provide(TestClock.layer()))
  );
}

/** Forks `effect` and records, by the test clock, when it ends. */
const timed = <A, E>(effect: Effect.Effect<A, E>) => Effect.forkChild(Effect.andThen(effect, Clock.currentTimeMillis));

/** The time a fiber of {@link timed} ended at, or undefined while it still runs. */
const endedAt = (fiber: Fiber.Fiber<number, unknown>): number | undefined => {
  const exit = fiber.pollUnsafe();
  return exit !== undefined && Exit.isSuccess(exit) ? exit.value : undefined;
};

/** Migrations that take an hour, and a rollback of 100 ms when they are cancelled. */
function hourLongMigrations() {
  const events: string[] = [];
  let slow = true;
  const migrator: PluginMigratorShape = {
    migrate: ({ pluginId }) =>
      Effect.suspend(() => {
        events.push(`migrate ${pluginId}`);
        if (!slow) return Effect.void;
        return Effect.sleep("1 hour").pipe(
          Effect.andThen(Effect.sync(() => events.push(`applied ${pluginId}`))),
          Effect.onInterrupt(() =>
            Effect.andThen(
              Effect.sleep("100 millis"),
              Effect.sync(() => events.push(`rolled back ${pluginId}`))
            )
          )
        );
      }),
  };
  return { events, migrator, finishFast: () => (slow = false) };
}

/** `plugin`, whose `enable` returns `context`: the services it provides. */
const withContext = (plugin: PluginDefinition, context: Context.Context<never>): PluginDefinition => ({
  ...plugin,
  enable: Effect.andThen(plugin.enable, Effect.succeed(context)),
});

/** A plugin with migrations, named after its version. */
const flaky = (name: string) => definePlugin({ id: "flaky", name, migrations });

/** A plugin whose release takes `millis`, recorded in `events` when it ends. */
function slowRelease(
  id: string,
  millis: number,
  events: string[],
  extra: Pick<Partial<PluginDefinition>, "provides" | "requires"> = {}
): PluginDefinition {
  const plugin = definePlugin({
    id,
    name: id,
    enable: Effect.addFinalizer(() =>
      Effect.andThen(
        Effect.sleep(`${millis} millis`),
        Clock.currentTimeMillis.pipe(Effect.map(now => void events.push(`${id} released at ${now}`)))
      )
    ),
  });
  return { ...plugin, ...extra };
}

describe("a shutdown during migrations", () => {
  test("cancels them, fails the plugin as interrupted, and ends within its budget", () => {
    const slow = hourLongMigrations();
    const notes = definePlugin({ id: "notes", name: "Notes", migrations });
    return onTestClock(
      [notes],
      { migrator: slow.migrator, migrationTimeout: "5 minutes", shutdownTimeout: "2 seconds" },
      manager =>
        Effect.gen(function* () {
          // An admin's `POST .../enable`, which holds the manager while the migrations run.
          const enabling = yield* Effect.forkChild(manager.enable("notes"));
          yield* TestClock.adjust("1 second");
          expect((yield* manager.status("notes")).state).toBe("migrating");

          const stopping = yield* timed(manager.disableAll);
          yield* TestClock.adjust("2 seconds");
          // Started at 1 s: done well within the 2 s budget, rollback included.
          expect(endedAt(stopping)).toBe(1_100);
          expect(slow.events).toEqual(["migrate notes", "rolled back notes"]);
          expect(yield* Fiber.join(enabling)).toMatchObject({
            state: "failed",
            failure: { reason: "interrupted", message: "the host stopped while the migrations were running" },
          });

          // Retried at the next start: the migrations run again, and the plugin starts.
          slow.finishFast();
          yield* manager.enableAll;
          expect((yield* manager.status("notes")).state).toBe("enabled");
        })
    );
  });

  test("close cancels the migrations an earlier timeout left running", () => {
    const slow = hourLongMigrations();
    const notes = definePlugin({ id: "notes", name: "Notes", migrations });
    return onTestClock(
      [notes],
      { migrator: slow.migrator, migrationTimeout: "1 second", shutdownTimeout: "2 seconds" },
      manager =>
        Effect.gen(function* () {
          const enabling = yield* Effect.forkChild(manager.enable("notes"));
          yield* TestClock.adjust("1 second");
          expect(yield* Fiber.join(enabling)).toMatchObject({ state: "failed", failure: { reason: "pending" } });

          const closing = yield* timed(manager.close);
          yield* TestClock.adjust("2 seconds");
          expect(endedAt(closing)).toBe(1_100);
          expect(slow.events).toEqual(["migrate notes", "rolled back notes"]);
        })
    );
  });

  test("an upgrade cut during its migrations keeps the new version, failed as interrupted", () => {
    const slow = hourLongMigrations();
    const v1 = definePlugin({ id: "notes", name: "Notes" });
    const v2 = definePlugin({ id: "notes", name: "Notes v2", migrations });
    return onTestClock(
      [v1],
      { migrator: slow.migrator, migrationTimeout: "5 minutes", shutdownTimeout: "2 seconds" },
      manager =>
        Effect.gen(function* () {
          yield* manager.enable("notes");
          // The loader's upgrade, never interruptible.
          const replacing = yield* Effect.forkChild(Effect.flip(manager.replace("notes", v2)));
          yield* TestClock.adjust("1 second");
          const stopping = yield* timed(manager.disableAll);
          yield* TestClock.adjust("2 seconds");
          expect(endedAt(stopping)).toBe(1_100);
          // The migrations may have committed just before their cancellation: the next start
          // runs the new version, whose migrations are then a no-op or run again.
          expect(yield* Fiber.join(replacing)).toMatchObject({
            _tag: "ReplaceFailed",
            current: "new",
            restored: false,
            failure: "interrupted",
          });
          expect(yield* manager.status("notes")).toMatchObject({
            name: "Notes v2",
            state: "failed",
            failure: { reason: "interrupted" },
          });
        })
    );
  });

  test("an upgrade halted while its rollback waits for the new version's release keeps its failure", () => {
    const v1 = definePlugin({ id: "notes", name: "Notes" });
    // Never starts, and its cleanup then hangs: the rollback waits for it.
    const v2 = definePlugin({
      id: "notes",
      name: "Notes v2",
      enable: Effect.andThen(
        Effect.addFinalizer(() => Effect.never),
        Effect.never
      ),
    });
    const timeouts: PluginManagerOptions = {
      enableTimeout: "10 seconds",
      disableTimeout: "10 seconds",
      shutdownTimeout: "15 seconds",
    };
    return onTestClock([v1], timeouts, manager =>
      Effect.gen(function* () {
        yield* manager.enable("notes");
        const replacing = yield* timed(Effect.flip(manager.replace("notes", v2)));
        // Its enable times out at 10 s; the rollback then waits for the cleanup.
        yield* TestClock.adjust("11 seconds");
        yield* manager.halt;
        yield* TestClock.adjust("1 second");
        expect(endedAt(replacing)).toBe(11_000);
        expect(yield* manager.status("notes")).toMatchObject({
          name: "Notes",
          state: "failed",
          failure: { reason: "timeout", message: "enable did not finish within 10s" },
        });
      })
    );
  });

  test("an upgrade cut before its migrations start puts the previous version back", () => {
    const slow = hourLongMigrations();
    const v1 = definePlugin({ id: "notes", name: "Notes" });
    const v2 = definePlugin({ id: "notes", name: "Notes v2", migrations });
    return onTestClock([v1], { migrator: slow.migrator }, manager =>
      Effect.gen(function* () {
        yield* manager.enable("notes");
        yield* manager.halt;
        expect(yield* Effect.flip(manager.replace("notes", v2))).toMatchObject({
          _tag: "ReplaceFailed",
          current: "previous",
          failure: "interrupted",
        });
        expect(yield* manager.status("notes")).toMatchObject({ name: "Notes", state: "failed" });
        expect(slow.events).toEqual([]);
      })
    );
  });
});

describe("a shutdown during a slow enable", () => {
  test("stops waiting for it, fails the plugin as interrupted, and releases what it acquired", () => {
    const events: string[] = [];
    const slow = definePlugin({
      id: "slow",
      name: "Slow",
      enable: Effect.andThen(
        Effect.addFinalizer(() => Effect.sync(() => events.push("released"))),
        Effect.sleep("8 seconds")
      ),
    });
    return onTestClock([slow], { enableTimeout: "10 seconds", shutdownTimeout: "2 seconds" }, manager =>
      Effect.gen(function* () {
        const enabling = yield* Effect.forkChild(manager.enable("slow"));
        yield* TestClock.adjust("1 second");
        const stopping = yield* timed(manager.disableAll);
        yield* TestClock.adjust("2 seconds");
        expect(endedAt(stopping)).toBe(1_000);
        expect(events).toEqual(["released"]);
        expect(yield* Fiber.join(enabling)).toMatchObject({
          state: "failed",
          failure: { reason: "interrupted", message: "the host stopped while enable was running" },
        });
      })
    );
  });
});

describe("an enable waiting for the previous release of its plugin", () => {
  test("stops waiting when the host stops, and starts nothing", () => {
    const hanging = definePlugin({ id: "hanging", name: "Hanging", enable: Effect.addFinalizer(() => Effect.never) });
    return onTestClock([hanging], { disableTimeout: "10 seconds", shutdownTimeout: "15 seconds" }, manager =>
      Effect.gen(function* () {
        yield* manager.enable("hanging");
        // Its release outlives `disableTimeout`, and goes on in the background.
        const disabling = yield* Effect.forkChild(manager.disable("hanging"));
        yield* TestClock.adjust("10 seconds");
        expect((yield* Fiber.join(disabling)).state).toBe("disabled");
        // The next enable waits for that release again, holding the manager.
        const enabling = yield* timed(manager.enable("hanging"));
        yield* TestClock.adjust("1 second");
        yield* manager.halt;
        const stopping = yield* timed(manager.disableAll);
        yield* TestClock.adjust("1 second");
        expect(endedAt(enabling)).toBe(11_000);
        expect((yield* manager.status("hanging")).state).toBe("disabled");
        // `disableAll` still has its budget: it waits `disableTimeout` for the release, then ends.
        yield* TestClock.adjust("20 seconds");
        expect(endedAt(stopping)).toBe(21_000);
      })
    );
  });
});

describe("after halt", () => {
  test("a queued operation starts nothing, until close", () => {
    const plugin = definePlugin({ id: "late", name: "Late" });
    return onTestClock([plugin], {}, manager =>
      Effect.gen(function* () {
        yield* manager.halt;
        expect((yield* manager.enable("late")).state).toBe("registered");
        yield* manager.disableAll;
        // `halt` outlasts `disableAll`: a watcher's late install starts nothing either.
        yield* manager.enableAll;
        expect((yield* manager.status("late")).state).toBe("registered");
      })
    );
  });

  test("between disableAll and the loader's close, an upgrade of a failed plugin restarts nothing", () => {
    let locked = true;
    const migrator: PluginMigratorShape = {
      migrate: ({ pluginId }) =>
        locked ? Effect.fail(new MigrationLocked({ pluginId, waited: Duration.seconds(1) })) : Effect.void,
    };
    const running = definePlugin({ id: "running", name: "Running" });
    return onTestClock([running, flaky("Flaky")], { migrator }, manager =>
      Effect.gen(function* () {
        yield* manager.enableAll;
        expect((yield* manager.list).map(plugin => plugin.state)).toEqual(["enabled", "failed"]);
        locked = false;
        // The host stops: halt first, then the plugins; the loader closes after them.
        yield* manager.halt;
        yield* manager.disableAll;
        // Meanwhile the watcher upgrades the failed plugin and enables it, as the loader does.
        yield* Effect.ignore(manager.replace("flaky", flaky("Flaky v2")));
        yield* manager.enable("flaky");
        yield* manager.enableAll;
        expect(yield* manager.retryFailed()).toEqual([]);
        expect((yield* manager.list).map(plugin => [plugin.name, plugin.state])).toEqual([
          ["Running", "disabled"],
          ["Flaky v2", "registered"],
        ]);
        yield* manager.close;
      })
    );
  });
});

describe("stopping, after halt", () => {
  test("an enable or enableAll leaves it set: retryFailed tries no failed plugin", () => {
    const migrator: PluginMigratorShape = {
      migrate: ({ pluginId }) => Effect.fail(new MigrationLocked({ pluginId, waited: Duration.seconds(1) })),
    };
    return onTestClock([flaky("Flaky")], { migrator }, manager =>
      Effect.gen(function* () {
        yield* manager.enableAll;
        expect((yield* manager.status("flaky")).failure?.reason).toBe("locked");
        yield* manager.halt;
        yield* manager.disableAll;
        yield* manager.enable("flaky");
        expect(yield* manager.retryFailed()).toEqual([]);
        yield* manager.enableAll;
        expect(yield* manager.retryFailed()).toEqual([]);
      })
    );
  });
});

describe("releases during a shutdown", () => {
  test("plugins that do not depend on each other release in parallel", () => {
    const events: string[] = [];
    const plugins = ["a", "b", "c"].map(id => slowRelease(id, 4_000, events));
    return onTestClock(plugins, { disableTimeout: "10 seconds", shutdownTimeout: "6 seconds" }, manager =>
      Effect.gen(function* () {
        yield* manager.enableAll;
        const stopping = yield* timed(manager.disableAll);
        yield* TestClock.adjust("5 seconds");
        expect(endedAt(stopping)).toBe(4_000);
        expect(events.toSorted()).toEqual(["a released at 4000", "b released at 4000", "c released at 4000"]);
      })
    );
  });

  test("a provider still releases after the plugins that require it, along a chain", () => {
    class Store extends Context.Service<Store, { readonly name: string }>()("store") {}
    class Index extends Context.Service<Index, { readonly name: string }>()("index") {}
    const events: string[] = [];
    // `search` requires `index`, which requires `store`; `other` requires nothing.
    const store = slowRelease("store", 1_000, events, { provides: [Store] });
    const index = slowRelease("index", 1_000, events, { provides: [Index], requires: [Store] });
    const search = slowRelease("search", 1_000, events, { requires: [Index] });
    const other = slowRelease("other", 1_000, events);
    const services = Effect.succeed(Context.add(Context.make(Store, { name: "store" }), Index, { name: "index" }));
    const providing = (plugin: PluginDefinition): PluginDefinition => ({
      ...plugin,
      enable: Effect.andThen(plugin.enable, services),
    });
    return onTestClock([providing(store), providing(index), search, other], { shutdownTimeout: "6 seconds" }, manager =>
      Effect.gen(function* () {
        yield* manager.enableAll;
        expect((yield* manager.list).every(plugin => plugin.state === "enabled")).toBe(true);
        const stopping = yield* timed(manager.disableAll);
        yield* TestClock.adjust("4 seconds");
        expect(endedAt(stopping)).toBe(3_000);
        expect(events.toSorted()).toEqual([
          "index released at 2000",
          "other released at 1000",
          "search released at 1000",
          "store released at 3000",
        ]);
        expect((yield* manager.list).map(plugin => plugin.state)).toEqual([
          "disabled",
          "disabled",
          "disabled",
          "disabled",
        ]);
      })
    );
  });

  test("a diamond releases its top first, both sides in parallel, then its base", () => {
    class Base extends Context.Service<Base, { readonly name: string }>()("base") {}
    class Left extends Context.Service<Left, { readonly name: string }>()("left") {}
    class Right extends Context.Service<Right, { readonly name: string }>()("right") {}
    const events: string[] = [];
    const plugins = [
      slowRelease("top", 1_000, events, { requires: [Left, Right] }),
      withContext(
        slowRelease("left", 1_000, events, { provides: [Left], requires: [Base] }),
        Context.make(Left, { name: "left" })
      ),
      withContext(
        slowRelease("right", 1_000, events, { provides: [Right], requires: [Base] }),
        Context.make(Right, { name: "right" })
      ),
      withContext(slowRelease("base", 1_000, events, { provides: [Base] }), Context.make(Base, { name: "base" })),
    ];
    return onTestClock(plugins, { shutdownTimeout: "6 seconds" }, manager =>
      Effect.gen(function* () {
        yield* manager.enableAll;
        expect((yield* manager.list).every(plugin => plugin.state === "enabled")).toBe(true);
        const stopping = yield* timed(manager.disableAll);
        yield* TestClock.adjust("4 seconds");
        expect(endedAt(stopping)).toBe(3_000);
        expect(events.toSorted()).toEqual([
          "base released at 3000",
          "left released at 2000",
          "right released at 2000",
          "top released at 1000",
        ]);
      })
    );
  });

  test("a release past the budget goes on in the background, and disableAll ends at the deadline", () => {
    const events: string[] = [];
    const hanging = slowRelease("hanging", 3_600_000, events);
    const quick = slowRelease("quick", 500, events);
    return onTestClock([hanging, quick], { disableTimeout: "10 seconds", shutdownTimeout: "2 seconds" }, manager =>
      Effect.gen(function* () {
        yield* manager.enableAll;
        const stopping = yield* timed(manager.disableAll);
        yield* TestClock.adjust("3 seconds");
        expect(endedAt(stopping)).toBe(2_000);
        expect(events).toEqual(["quick released at 500"]);
        expect((yield* manager.list).map(plugin => plugin.state)).toEqual(["disabled", "disabled"]);
      })
    );
  });
});
