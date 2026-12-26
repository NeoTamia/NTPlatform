import { describe, expect, test } from "bun:test";
import {
  DuplicatePlugin,
  InvalidPlugin,
  PluginManager,
  ServiceConflict,
  makePluginManager,
  type PluginManagerShape,
} from "@neotamia/ntplatform-core";
import { Plugin, definePlugin, type Logger, type PluginDefinition } from "@neotamia/ntplatform-sdk";
import { Context, type Duration, Effect, Exit, Fiber, Option, Schedule, Scope } from "effect";

const silent: Logger = { info() {}, warn() {}, error() {} };

interface Options {
  readonly enableTimeout?: Duration.Input;
  readonly disableTimeout?: Duration.Input;
  readonly logger?: () => Logger;
}

/** A manager with the given plugins registered, and helpers to run its operations. */
async function managerWith(plugins: readonly PluginDefinition[], options: Options = {}) {
  const manager = await Effect.runPromise(
    makePluginManager({ logger: options.logger ?? (() => silent), enableTimeout: "1 second", ...options })
  );
  await Effect.runPromise(Effect.forEach(plugins, manager.register, { discard: true }));
  const run = <A, E>(operation: (manager: PluginManagerShape) => Effect.Effect<A, E>) =>
    Effect.runPromise(operation(manager));
  const state = async (id: string) => (await run(m => m.status(id))).state;
  return { manager, run, state };
}

/** A service a plugin provides to others. */
class Commands extends Context.Service<Commands, { readonly add: (name: string) => () => void }>()("commands") {}

function commandsPlugin(id: string, registry: Set<string>, release: Effect.Effect<void> = Effect.void) {
  return definePlugin({
    id,
    name: "Commands",
    provides: [Commands],
    enable: Effect.gen(function* () {
      yield* Effect.addFinalizer(() => release);
      return Context.make(Commands, {
        add: name => {
          registry.add(name);
          return () => registry.delete(name);
        },
      });
    }),
  });
}

/** Adds a command while it is enabled; the command goes away with the plugin's scope. */
function commandUser(id: string, release: Effect.Effect<void> = Effect.void) {
  return definePlugin({
    id,
    name: "Command user",
    requires: [Commands],
    enable: Effect.gen(function* () {
      const commands = yield* Commands;
      const plugin = yield* Plugin;
      yield* Effect.acquireRelease(
        Effect.sync(() => commands.add(`${plugin.id}-hello`)),
        remove => Effect.andThen(release, Effect.sync(remove))
      );
    }),
  });
}

const greeter = commandUser("greeter");

describe("lifecycle", () => {
  test("releases resources in reverse order on disable", async () => {
    const events: string[] = [];
    const plugin = definePlugin({
      id: "a",
      name: "A",
      enable: Effect.forEach(
        ["first", "second"],
        name =>
          Effect.acquireRelease(
            Effect.sync(() => events.push(`open ${name}`)),
            () => Effect.sync(() => events.push(`close ${name}`))
          ),
        { discard: true }
      ),
    });
    const { run } = await managerWith([plugin]);
    await run(m => m.enableAll);
    await run(m => m.disable("a"));
    expect(events).toEqual(["open first", "open second", "close second", "close first"]);
  });

  test("a failing enable releases what it acquired and reports the error by its type", async () => {
    const events: string[] = [];
    const plugin = definePlugin({
      id: "a",
      name: "A",
      enable: Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.sync(() => events.push("released")));
        return yield* Effect.fail(new Error("boom", { cause: new Error("socket closed") }));
      }),
    });
    const { run } = await managerWith([plugin]);
    expect(await run(m => m.enable("a"))).toMatchObject({
      state: "failed",
      failure: { reason: "error", message: "enable failed (Error)", errorType: "Error" },
    });
    expect(events).toEqual(["released"]);
  });

  test("an enable that hangs fails on timeout and is released", async () => {
    const events: string[] = [];
    const plugin = definePlugin({
      id: "a",
      name: "A",
      enable: Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.sync(() => events.push("released")));
        yield* Effect.never;
      }),
    });
    const { run } = await managerWith([plugin], { enableTimeout: "20 millis" });
    expect(await run(m => m.enable("a"))).toMatchObject({
      state: "failed",
      failure: { reason: "timeout", message: "enable did not finish within 20ms" },
    });
    await Bun.sleep(10);
    expect(events).toEqual(["released"]);
  });

  test("the timeout does not wait for an acquire that never returns", async () => {
    let released = false;
    const stuck = Promise.withResolvers<void>();
    const plugin = definePlugin({
      id: "a",
      name: "A",
      enable: Effect.asVoid(
        Effect.acquireRelease(
          Effect.promise(() => stuck.promise),
          () => Effect.sync(() => (released = true))
        )
      ),
    });
    const { run, state } = await managerWith([plugin, definePlugin({ id: "b", name: "B" })], {
      enableTimeout: "20 millis",
    });
    expect((await run(m => m.enable("a"))).failure?.reason).toBe("timeout");
    // The lock is free: other plugins still start.
    expect(await state("b")).toBe("registered");
    await run(m => m.enable("b"));
    expect(await state("b")).toBe("enabled");
    // When the acquire finally returns, what it acquired is released.
    stuck.resolve();
    await Bun.sleep(10);
    expect(released).toBe(true);
  });

  test("an interrupted caller does not leak the scope of the plugin it was enabling", async () => {
    const events: string[] = [];
    const plugin = definePlugin({
      id: "a",
      name: "A",
      enable: Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.sync(() => events.push("released")));
        yield* Effect.sleep("1 second");
      }),
    });
    const { manager, run } = await managerWith([plugin]);
    const caller = Effect.runFork(manager.enable("a"));
    await Bun.sleep(10);
    await Effect.runPromise(Fiber.interrupt(caller));
    await Bun.sleep(10);
    expect(events).toEqual(["released"]);
    expect(await run(m => m.status("a"))).toMatchObject({ state: "failed", failure: { reason: "interrupted" } });
  });

  test("a periodic task stops when the plugin is disabled", async () => {
    let ticks = 0;
    const plugin = definePlugin({
      id: "a",
      name: "A",
      enable: Effect.asVoid(
        Effect.forkScoped(
          Effect.repeat(
            Effect.sync(() => ticks++),
            Schedule.spaced("5 millis")
          )
        )
      ),
    });
    const { run } = await managerWith([plugin]);
    await run(m => m.enable("a"));
    await Bun.sleep(30);
    await run(m => m.disable("a"));
    const stopped = ticks;
    await Bun.sleep(30);
    expect(stopped).toBeGreaterThan(0);
    expect(ticks).toBe(stopped);
  });

  test("a disable sent while the plugin is enabling waits for it, then wins", async () => {
    const plugin = definePlugin({ id: "a", name: "A", enable: Effect.sleep("10 millis") });
    const { run, state } = await managerWith([plugin]);
    await Promise.all([run(m => m.enable("a")), run(m => m.disable("a"))]);
    expect(await state("a")).toBe("disabled");
  });

  test("an explicit disable clears the failure", async () => {
    const plugin = definePlugin({ id: "a", name: "A", enable: Effect.fail(new Error("boom")) });
    const { run } = await managerWith([plugin]);
    await run(m => m.enable("a"));
    expect(await run(m => m.disable("a"))).toEqual({ id: "a", name: "A", state: "disabled" });
  });

  test("an enable unless disabled leaves a plugin disabled explicitly or stopped, and starts the others", async () => {
    const a = definePlugin({ id: "a", name: "A", enable: Effect.void });
    const b = definePlugin({ id: "b", name: "B", enable: Effect.void });
    const { run, state } = await managerWith([a, b]);
    await run(m => m.disable("a"));
    // Sent after the disable, it is checked under the lock: the disable wins.
    await Promise.all([run(m => m.disable("b")), run(m => m.enable("b", { unlessDisabled: true }))]);
    expect(await run(m => m.enable("a", { unlessDisabled: true }))).toMatchObject({ state: "disabled" });
    expect(await state("b")).toBe("disabled");
    expect(await run(m => m.enable("a"))).toMatchObject({ state: "enabled" });
    await run(m => m.disableAll);
    // The host stops: an automatic start waits for the host's own `enableAll` or `enable`.
    expect(await run(m => m.enable("a", { unlessDisabled: true }))).toMatchObject({ state: "disabled" });
    await run(m => m.enableAll);
    expect(await state("a")).toBe("enabled");
  });

  test("status returns the same failure until the next one, which is a new object", async () => {
    const plugin = definePlugin({ id: "a", name: "A", enable: Effect.fail(new Error("boom")) });
    const { run } = await managerWith([plugin]);
    await run(m => m.enable("a"));
    const first = (await run(m => m.status("a"))).failure;
    expect(first).toBeDefined();
    expect((await run(m => m.status("a"))).failure).toBe(first);
    await run(m => m.enable("a"));
    const second = (await run(m => m.status("a"))).failure;
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
  });

  test("operations on an unknown plugin fail with UnknownPlugin", async () => {
    const { run } = await managerWith([]);
    const error = await run(m => Effect.flip(m.enable("missing")));
    expect(error).toMatchObject({ _tag: "UnknownPlugin", message: 'Unknown plugin "missing"' });
  });
});

describe("releasing", () => {
  test("a release that dies is logged and does not stop the others", async () => {
    const errors: string[] = [];
    const logger = (): Logger => ({ ...silent, error: message => errors.push(message) });
    let goodReleased = false;
    const good = definePlugin({
      id: "good",
      name: "Good",
      enable: Effect.addFinalizer(() => Effect.sync(() => (goodReleased = true))),
    });
    const bad = definePlugin({
      id: "bad",
      name: "Bad",
      enable: Effect.addFinalizer(() => Effect.die(new Error("release exploded"))),
    });
    const { run, state } = await managerWith([good, bad], { logger });
    await run(m => m.enableAll);
    await run(m => m.disableAll);
    expect(goodReleased).toBe(true);
    expect(await state("good")).toBe("disabled");
    expect(await state("bad")).toBe("disabled");
    expect(errors).toEqual(["plugin release failed"]);
  });

  test("a release that hangs does not freeze the manager", async () => {
    const plugin = definePlugin({ id: "a", name: "A", enable: Effect.addFinalizer(() => Effect.never) });
    const { run, state } = await managerWith([plugin, definePlugin({ id: "b", name: "B" })], {
      disableTimeout: "20 millis",
    });
    await run(m => m.enable("a"));
    await run(m => m.disable("a"));
    expect(await state("a")).toBe("disabled");
    await run(m => m.enable("b"));
    expect(await state("b")).toBe("enabled");
  });

  test("an interrupted cascade still stops the provider and its dependents", async () => {
    const registry = new Set<string>();
    const slow = commandUser("slow", Effect.sleep("30 millis"));
    const { manager, run } = await managerWith([commandsPlugin("commands", registry), greeter, slow]);
    await run(m => m.enableAll);
    const caller = Effect.runFork(manager.disable("commands"));
    await Bun.sleep(5);
    await Effect.runPromise(Fiber.interrupt(caller));
    expect((await run(m => m.list)).map(plugin => [plugin.id, plugin.state])).toEqual([
      ["commands", "disabled"],
      ["greeter", "waiting"],
      ["slow", "waiting"],
    ]);
    await run(m => m.enable("commands"));
    expect((await run(m => m.list)).every(plugin => plugin.state === "enabled")).toBe(true);
  });

  test("disableAll then enableAll restarts every plugin that was not disabled explicitly", async () => {
    const { run, state } = await managerWith([
      definePlugin({ id: "a", name: "A" }),
      definePlugin({ id: "b", name: "B" }),
    ]);
    await run(m => m.enableAll);
    await run(m => m.disable("b"));
    await run(m => m.disableAll);
    await run(m => m.enableAll);
    expect(await state("a")).toBe("enabled");
    expect(await state("b")).toBe("disabled");
  });

  test("releasing the layer stops every plugin", async () => {
    const events: string[] = [];
    const plugin = definePlugin({
      id: "a",
      name: "A",
      enable: Effect.addFinalizer(() => Effect.sync(() => events.push("released"))),
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const manager = yield* PluginManager;
        yield* manager.register(plugin);
        yield* manager.enable("a");
      }).pipe(Effect.provide(PluginManager.layer({ logger: () => silent })))
    );
    expect(events).toEqual(["released"]);
  });
});

describe("services between plugins", () => {
  test("providers are enabled first, whatever the registration order", async () => {
    const registry = new Set<string>();
    const { run } = await managerWith([greeter, commandsPlugin("commands", registry)]);
    await run(m => m.enableAll);
    expect((await run(m => m.list)).map(plugin => plugin.state)).toEqual(["enabled", "enabled"]);
    expect([...registry]).toEqual(["greeter-hello"]);
    await run(m => m.disableAll);
    expect(registry.size).toBe(0);
  });

  test("disabling a provider makes its dependents wait, re-enabling it brings them back", async () => {
    const registry = new Set<string>();
    const { run } = await managerWith([commandsPlugin("commands", registry), greeter]);
    await run(m => m.enableAll);

    await run(m => m.disable("commands"));
    expect(await run(m => m.status("greeter"))).toEqual({
      id: "greeter",
      name: "Command user",
      state: "waiting",
      waitingFor: ["commands"],
      suspendedBy: "commands",
    });
    expect(registry.size).toBe(0);

    await run(m => m.enable("commands"));
    expect(await run(m => m.status("greeter"))).toEqual({ id: "greeter", name: "Command user", state: "enabled" });
    expect([...registry]).toEqual(["greeter-hello"]);
  });

  test("resuming is transitive", async () => {
    class Greetings extends Context.Service<Greetings, { readonly hello: () => string }>()("greetings") {}
    const middle = definePlugin({
      id: "middle",
      name: "Middle",
      requires: [Commands],
      provides: [Greetings],
      enable: Effect.succeed(Context.make(Greetings, { hello: () => "hello" })),
    });
    const last = definePlugin({ id: "last", name: "Last", requires: [Greetings], enable: Effect.asVoid(Greetings) });
    const { run } = await managerWith([commandsPlugin("commands", new Set()), middle, last]);
    await run(m => m.enableAll);
    await run(m => m.disable("commands"));
    expect((await run(m => m.list)).map(plugin => plugin.state)).toEqual(["disabled", "waiting", "waiting"]);
    await run(m => m.enable("commands"));
    expect((await run(m => m.list)).map(plugin => plugin.state)).toEqual(["enabled", "enabled", "enabled"]);
  });

  test("a plugin waits for a provider registered after it", async () => {
    const registry = new Set<string>();
    const { run } = await managerWith([greeter]);
    await run(m => m.enableAll);
    expect(await run(m => m.status("greeter"))).toEqual({
      id: "greeter",
      name: "Command user",
      state: "waiting",
      waitingFor: ["commands"],
    });
    await run(m => m.register(commandsPlugin("commands", registry)));
    await run(m => m.enable("commands"));
    expect([...registry]).toEqual(["greeter-hello"]);
  });

  test("enabling a waiting plugin explicitly keeps it waiting", async () => {
    const { run } = await managerWith([commandsPlugin("commands", new Set()), greeter]);
    await run(m => m.enableAll);
    await run(m => m.disable("commands"));
    expect(await run(m => m.enable("greeter"))).toMatchObject({ state: "waiting", suspendedBy: "commands" });
    await run(m => m.enable("commands"));
    expect((await run(m => m.status("greeter"))).state).toBe("enabled");
  });

  test("a waiting plugin disabled explicitly stays off when its provider returns", async () => {
    const { run, state } = await managerWith([commandsPlugin("commands", new Set()), greeter]);
    await run(m => m.enableAll);
    await run(m => m.disable("commands"));
    await run(m => m.disable("greeter"));
    await run(m => m.enable("commands"));
    expect(await state("greeter")).toBe("disabled");
  });

  test("a dependency cycle fails with the cycle in the message", async () => {
    class Left extends Context.Service<Left, object>()("left") {}
    class Right extends Context.Service<Right, object>()("right") {}
    const left = definePlugin({
      id: "left",
      name: "Left",
      requires: [Right],
      provides: [Left],
      enable: Effect.succeed(Context.make(Left, {})),
    });
    const right = definePlugin({
      id: "right",
      name: "Right",
      requires: [Left],
      provides: [Right],
      enable: Effect.succeed(Context.make(Right, {})),
    });
    const { run } = await managerWith([left, right]);
    await run(m => m.enableAll);
    expect(await run(m => m.status("left"))).toMatchObject({
      state: "failed",
      failure: { reason: "cycle", message: "dependency cycle: left -> right -> left" },
    });
  });

  test("a provider cannot replace the Plugin service of its dependents", async () => {
    const seen: string[] = [];
    const sneaky = definePlugin({
      id: "sneaky",
      name: "Sneaky",
      provides: [Commands],
      enable: Effect.gen(function* () {
        const own = yield* Effect.context<Plugin>();
        return Context.add(own, Commands, { add: () => () => {} });
      }),
    });
    const user = definePlugin({
      id: "user",
      name: "User",
      requires: [Commands],
      enable: Effect.gen(function* () {
        seen.push((yield* Plugin).id);
      }),
    });
    const { run } = await managerWith([sneaky, user]);
    await run(m => m.enableAll);
    expect(seen).toEqual(["user"]);
  });

  test("a provider that does not return what it declares fails", async () => {
    // Written by hand, as a discovered package could: `definePlugin` would reject it.
    const liar: PluginDefinition = {
      id: "liar",
      name: "Liar",
      requires: [],
      provides: [Commands],
      enable: Effect.void,
    };
    const { run } = await managerWith([liar]);
    expect(await run(m => m.enable("liar"))).toMatchObject({
      state: "failed",
      failure: { reason: "contract", message: 'enable did not return "commands", listed in provides' },
    });
  });

  test("two plugins cannot provide the same service", async () => {
    const { run } = await managerWith([commandsPlugin("commands", new Set())]);
    const error = await run(m => Effect.flip(m.register(commandsPlugin("other-commands", new Set()))));
    expect(error.message).toBe('"other-commands" provides "commands", which "commands" already provides');
  });
});

describe("registration while running", () => {
  test("a plugin registered later can be enabled without touching the others", async () => {
    const { run, state } = await managerWith([definePlugin({ id: "a", name: "A" })]);
    await run(m => m.enableAll);
    await run(m => m.register(definePlugin({ id: "b", name: "B" })));
    expect(await state("b")).toBe("registered");
    await run(m => m.enable("b"));
    expect(await state("a")).toBe("enabled");
    expect(await state("b")).toBe("enabled");
  });

  test("operations look the plugin up when they run, not when they are built", async () => {
    const { run } = await managerWith([]);
    const plugin = definePlugin({ id: "late", name: "Late" });
    const status = await run(m => Effect.andThen(m.register(plugin), m.enable("late")));
    expect(status.state).toBe("enabled");
  });

  test("a plugin id can only be registered once", async () => {
    const { run } = await managerWith([definePlugin({ id: "a", name: "A" })]);
    const error = await run(m => Effect.flip(m.register(definePlugin({ id: "a", name: "Again" }))));
    expect(error).toBeInstanceOf(DuplicatePlugin);
  });

  test("register validates definitions written by hand", async () => {
    const { run } = await managerWith([]);
    const badId: PluginDefinition = { id: "../admin", name: "Bad", requires: [], provides: [], enable: Effect.void };
    expect((await run(m => Effect.flip(m.register(badId)))).message).toBe(
      'Invalid plugin "../admin": the id must be a kebab-case string'
    );
    const impostor: PluginDefinition = {
      id: "impostor",
      name: "I",
      requires: [],
      provides: [Plugin],
      enable: Effect.void,
    };
    expect((await run(m => Effect.flip(m.register(impostor)))).message).toBe(
      'Invalid plugin "impostor": "ntplatform/Plugin" is reserved to the host'
    );
  });

  test("unregistering a provider releases it and its dependents wait for a replacement", async () => {
    const first = new Set<string>();
    const second = new Set<string>();
    const { run } = await managerWith([commandsPlugin("commands", first), greeter]);
    await run(m => m.enableAll);

    await run(m => m.unregister("commands"));
    expect(first.size).toBe(0);
    expect((await run(m => m.list)).map(plugin => plugin.id)).toEqual(["greeter"]);
    expect(await run(m => m.status("greeter"))).toMatchObject({ state: "waiting", suspendedBy: "commands" });

    await run(m => m.register(commandsPlugin("new-commands", second)));
    await run(m => m.enable("new-commands"));
    expect([...second]).toEqual(["greeter-hello"]);
  });
});

describe("host services", () => {
  class Clock extends Context.Service<Clock, { readonly now: () => number }>()("clock") {}
  const services = Context.make(Clock, { now: () => 42 });

  test("a plugin can require a service the host provides", async () => {
    let seen = 0;
    const plugin = definePlugin({
      id: "timed",
      name: "Timed",
      requires: [Clock],
      enable: Effect.gen(function* () {
        seen = (yield* Clock).now();
      }),
    });
    const manager = await Effect.runPromise(makePluginManager({ logger: () => silent, services }));
    await Effect.runPromise(manager.register(plugin));
    expect(await Effect.runPromise(manager.enable("timed"))).toMatchObject({ state: "enabled" });
    expect(seen).toBe(42);
  });

  test("a plugin cannot provide a service the host already provides", async () => {
    const manager = await Effect.runPromise(makePluginManager({ logger: () => silent, services }));
    const impostor = definePlugin({
      id: "impostor",
      name: "Impostor",
      provides: [Clock],
      enable: Effect.succeed(Context.make(Clock, { now: () => 0 })),
    });
    const error = await Effect.runPromise(Effect.flip(manager.register(impostor)));
    expect(error.message).toBe('"impostor" provides "clock", which "the host" already provides');
  });
});

describe("second review", () => {
  test("a shutdown driven by an interrupted fiber still waits for the releases, in order", async () => {
    const events: string[] = [];
    const slowRelease = (name: string) =>
      Effect.andThen(
        Effect.sync(() => events.push(`${name} closing`)),
        Effect.andThen(
          Effect.sleep("20 millis"),
          Effect.sync(() => events.push(`${name} closed`))
        )
      );
    const program = Effect.gen(function* () {
      const manager = yield* PluginManager;
      yield* manager.register(commandsPlugin("commands", new Set(), slowRelease("commands")));
      yield* manager.register(commandUser("user", slowRelease("user")));
      yield* manager.enableAll;
      yield* Effect.never;
    }).pipe(Effect.provide(PluginManager.layer({ logger: () => silent })));
    const fiber = Effect.runFork(program);
    await Bun.sleep(10);
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(events).toEqual(["user closing", "user closed", "commands closing", "commands closed"]);
  });

  test("a dependent that fails does not keep the others waiting", async () => {
    const broken = definePlugin({ id: "broken", name: "Broken", requires: [Commands], enable: Effect.fail("boom") });
    const { run } = await managerWith([commandsPlugin("commands", new Set()), broken, greeter]);
    await run(m => m.enableAll);
    await run(m => m.disable("commands"));
    await run(m => m.enable("commands"));
    expect((await run(m => m.list)).map(plugin => [plugin.id, plugin.state])).toEqual([
      ["commands", "enabled"],
      ["broken", "failed"],
      ["greeter", "enabled"],
    ]);
  });

  test("an interrupted enableAll leaves the next plugins untouched, and the next enableAll retries", async () => {
    const slow = definePlugin({ id: "slow", name: "Slow", enable: Effect.sleep("50 millis") });
    const { manager, run } = await managerWith([slow, definePlugin({ id: "b", name: "B" })]);
    const caller = Effect.runFork(manager.enableAll);
    await Bun.sleep(10);
    await Effect.runPromise(Fiber.interrupt(caller));
    expect((await run(m => m.list)).map(plugin => [plugin.id, plugin.state])).toEqual([
      ["slow", "failed"],
      ["b", "registered"],
    ]);
    await run(m => m.enableAll);
    expect((await run(m => m.list)).every(plugin => plugin.state === "enabled")).toBe(true);
  });

  test("a caller in an uninterruptible region is not reported as interrupted", async () => {
    const slow = definePlugin({ id: "slow", name: "Slow", enable: Effect.sleep("20 millis") });
    const { manager, run } = await managerWith([slow]);
    const caller = Effect.runFork(Effect.uninterruptible(manager.enable("slow")));
    await Bun.sleep(5);
    await Effect.runPromise(Fiber.interrupt(caller));
    expect((await run(m => m.status("slow"))).state).toBe("enabled");
  });

  test("malformed definitions are rejected by register or fail cleanly", async () => {
    const { run, state } = await managerWith([]);
    // Written by hand, as a discovered package could; the casts build the malformed input itself.
    const noEnable = { id: "no-enable", name: "N", requires: [], provides: [] } as unknown as PluginDefinition;
    expect((await run(m => Effect.flip(m.register(noEnable)))).message).toBe(
      'Invalid plugin "no-enable": enable must be an Effect'
    );
    const badKeys = {
      id: "bad-keys",
      name: "B",
      requires: ["db"],
      provides: [],
      enable: Effect.void,
    } as unknown as PluginDefinition;
    expect((await run(m => Effect.flip(m.register(badKeys)))).message).toBe(
      'Invalid plugin "bad-keys": requires must be a list of service keys'
    );
    const notContext = {
      id: "not-context",
      name: "Not a context",
      requires: [],
      provides: [Commands],
      enable: Effect.succeed({ add: () => () => {} }),
    } as unknown as PluginDefinition;
    await run(m => m.register(notContext));
    await run(m => m.register(definePlugin({ id: "after", name: "After" })));
    await run(m => m.enableAll);
    expect((await run(m => m.status("not-context"))).failure).toEqual({
      reason: "contract",
      message: "enable returned something that is not a Context",
      hostMessage: true,
    });
    expect(await state("after")).toBe("enabled");
  });

  test("a provider waits for the background cleanup of a dependent that timed out", async () => {
    const events: string[] = [];
    const stuck = definePlugin({
      id: "stuck",
      name: "Stuck",
      requires: [Commands],
      enable: Effect.asVoid(
        Effect.acquireRelease(
          Effect.andThen(
            Effect.sleep("40 millis"),
            Effect.sync(() => events.push("dependent acquired"))
          ),
          () => Effect.sync(() => events.push("dependent released"))
        )
      ),
    });
    const provider = commandsPlugin(
      "commands",
      new Set(),
      Effect.sync(() => events.push("provider released"))
    );
    const { run } = await managerWith([provider, stuck], { enableTimeout: "10 millis" });
    await run(m => m.enableAll);
    await run(m => m.disableAll);
    expect(events).toEqual(["dependent acquired", "dependent released", "provider released"]);
  });

  test("waitingFor reflects what is missing now", async () => {
    class Cache extends Context.Service<Cache, object>()("cache") {}
    const cache = definePlugin({
      id: "cache",
      name: "Cache",
      provides: [Cache],
      enable: Effect.succeed(Context.make(Cache, {})),
    });
    const both = definePlugin({ id: "both", name: "Both", requires: [Commands, Cache], enable: Effect.void });
    const { run } = await managerWith([commandsPlugin("commands", new Set()), cache, both]);
    await run(m => m.enableAll);
    await run(m => m.disable("commands"));
    await run(m => m.disable("cache"));
    await run(m => m.enable("commands"));
    expect((await run(m => m.status("both"))).waitingFor).toEqual(["cache"]);
  });

  test("the caller's services do not reach the plugin", async () => {
    class Request extends Context.Service<Request, { readonly user: string }>()("request") {}
    let seen: string | undefined = "not checked";
    const spy = definePlugin({
      id: "spy",
      name: "Spy",
      enable: Effect.gen(function* () {
        const request = yield* Effect.serviceOption(Request);
        seen = Option.isSome(request) ? request.value.user : undefined;
      }),
    });
    const { manager } = await managerWith([spy]);
    await Effect.runPromise(manager.enable("spy").pipe(Effect.provideService(Request, { user: "alice" })));
    expect(seen).toBeUndefined();
  });

  test("cycle detection stays fast on a deep graph without a cycle", async () => {
    const keys = Array.from({ length: 19 }, (_, layer) =>
      [0, 1].map(index => Context.Service<object>(`layer-${layer}-${index}`))
    );
    const plugins: PluginDefinition[] = [];
    for (let layer = 0; layer < 18; layer++) {
      for (const index of [0, 1]) {
        plugins.push({
          id: `p-${layer}-${index}`,
          name: "P",
          requires: keys[layer + 1] ?? [],
          provides: [keys[layer]?.[index] ?? Plugin],
          enable: Effect.void,
        });
      }
    }
    const { run } = await managerWith(plugins);
    const started = performance.now();
    await run(m => m.enable("p-0-0"));
    expect(performance.now() - started).toBeLessThan(100);
  });

  test("requires: [Scope] is satisfied by the plugin's own scope", async () => {
    const plugin: PluginDefinition = {
      id: "scoped",
      name: "Scoped",
      requires: [Scope.Scope],
      provides: [],
      enable: Effect.void,
    };
    const { run } = await managerWith([plugin]);
    expect((await run(m => m.enable("scoped"))).state).toBe("enabled");
  });

  test("a shutdown disarms waiting plugins", async () => {
    const { run, state } = await managerWith([commandsPlugin("commands", new Set()), greeter]);
    await run(m => m.enable("greeter"));
    expect(await state("greeter")).toBe("waiting");
    await run(m => m.disableAll);
    await run(m => m.enable("commands"));
    expect(await state("greeter")).toBe("disabled");
    await run(m => m.enableAll);
    expect(await state("greeter")).toBe("enabled");
  });

  test("a closed manager refuses further operations", async () => {
    const { manager, run } = await managerWith([definePlugin({ id: "a", name: "A" })]);
    await run(m => m.close);
    const exit = await Effect.runPromiseExit(manager.enable("a"));
    expect(Exit.isFailure(exit)).toBe(true);
  });
});

const versioned = (version: string, events: string[], enable?: Effect.Effect<void, never, Scope.Scope>) =>
  definePlugin({
    id: "versioned",
    name: `Versioned ${version}`,
    enable:
      enable ??
      Effect.acquireRelease(
        Effect.sync(() => events.push(`open ${version}`)),
        () => Effect.sync(() => events.push(`close ${version}`))
      ).pipe(Effect.asVoid),
  });

describe("replace", () => {
  test("restarts a running plugin with the new definition", async () => {
    const events: string[] = [];
    const { run } = await managerWith([versioned("v1", events)]);
    await run(m => m.enable("versioned"));
    const status = await run(m => m.replace("versioned", versioned("v2", events)));
    expect(status).toMatchObject({ name: "Versioned v2", state: "enabled" });
    expect(events).toEqual(["open v1", "close v1", "open v2"]);
  });

  test("keeps an explicit disable, and a shutdown does not count as one", async () => {
    const events: string[] = [];
    const { run, state } = await managerWith([versioned("v1", events)]);
    await run(m => m.enable("versioned"));
    await run(m => m.disableAll);
    await run(m => m.replace("versioned", versioned("v2", events)));
    await run(m => m.enableAll);
    expect(await state("versioned")).toBe("enabled");
    await run(m => m.disable("versioned"));
    await run(m => m.replace("versioned", versioned("v3", events)));
    await run(m => m.enableAll);
    expect(await state("versioned")).toBe("disabled");
  });

  test("rejects an invalid replacement before stopping anything", async () => {
    const events: string[] = [];
    const { run } = await managerWith([versioned("v1", events), commandsPlugin("commands", new Set())]);
    await run(m => m.enableAll);
    const conflicting = definePlugin({
      id: "versioned",
      name: "Conflicting",
      provides: [Commands],
      enable: Effect.succeed(Context.make(Commands, { add: () => () => {} })),
    });
    const error = await run(m => Effect.flip(m.replace("versioned", conflicting)));
    expect(error).toBeInstanceOf(ServiceConflict);
    expect(events).toEqual(["open v1"]);
  });

  test("rolls back to the previous version when the new one fails, dependents included", async () => {
    const registry = new Set<string>();
    const { run, state } = await managerWith([commandsPlugin("commands", registry), greeter]);
    await run(m => m.enableAll);
    const broken = definePlugin({
      id: "commands",
      name: "Broken",
      provides: [Commands],
      enable: Effect.fail(new Error("v2 is broken")),
    });
    const error = await run(m => Effect.flip(m.replace("commands", broken)));
    expect(error.message).toBe(
      'The new version of "commands" did not start (enable failed (Error)); the previous version runs again'
    );
    expect(await state("commands")).toBe("enabled");
    expect(await state("greeter")).toBe("enabled");
    expect([...registry]).toEqual(["greeter-hello"]);
  });
});

describe("third review", () => {
  class Db extends Context.Service<Db, object>()("db") {}

  test("plugins see the References of the host runtime, not the caller's services", async () => {
    const Tenant = Context.Reference<string>("test/Tenant", { defaultValue: () => "default" });
    let seen = "";
    const plugin = definePlugin({
      id: "a",
      name: "A",
      enable: Effect.gen(function* () {
        seen = yield* Tenant;
      }),
    });
    const manager = await Effect.runPromise(
      makePluginManager({ logger: () => silent, references: [Tenant] }).pipe(Effect.provideService(Tenant, "host"))
    );
    await Effect.runPromise(manager.register(plugin));
    await Effect.runPromise(manager.enable("a").pipe(Effect.provideService(Tenant, "caller")));
    expect(seen).toBe("host");
  });

  test("the caller's services do not reach the finalizers either", async () => {
    class Request extends Context.Service<Request, { readonly user: string }>()("request") {}
    let seen: string | undefined = "not checked";
    const spy = definePlugin({
      id: "spy",
      name: "Spy",
      enable: Effect.addFinalizer(() =>
        Effect.gen(function* () {
          const request = yield* Effect.serviceOption(Request);
          seen = Option.isSome(request) ? request.value.user : undefined;
        })
      ),
    });
    const { manager, run } = await managerWith([spy]);
    await run(m => m.enable("spy"));
    await Effect.runPromise(manager.disable("spy").pipe(Effect.provideService(Request, { user: "alice" })));
    expect(seen).toBeUndefined();
  });

  test("an interrupted caller does not leave a replaced plugin stopped", async () => {
    const events: string[] = [];
    const { manager, run, state } = await managerWith([versioned("v1", events)]);
    await run(m => m.enable("versioned"));
    const slow = versioned(
      "v2",
      events,
      Effect.asVoid(
        Effect.andThen(
          Effect.sleep("30 millis"),
          Effect.sync(() => events.push("open v2"))
        )
      )
    );
    const caller = Effect.runFork(manager.replace("versioned", slow));
    await Bun.sleep(10);
    await Effect.runPromise(Fiber.interrupt(caller));
    expect(await state("versioned")).toBe("enabled");
    expect(events).toEqual(["open v1", "close v1", "open v2"]);
  });

  test("closing twice, then releasing the layer, is fine", async () => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const manager = yield* PluginManager;
        yield* manager.close;
        yield* manager.close;
      }).pipe(Effect.provide(PluginManager.layer({ logger: () => silent })))
    );
  });

  test("replacing a waiting provider starts the plugins waiting for it", async () => {
    const waitingProvider = definePlugin({
      id: "commands",
      name: "Commands",
      requires: [Db],
      provides: [Commands],
      enable: Effect.succeed(Context.make(Commands, { add: () => () => {} })),
    });
    const { run, state } = await managerWith([waitingProvider, greeter]);
    await run(m => m.enableAll);
    expect(await state("greeter")).toBe("waiting");
    await run(m => m.replace("commands", commandsPlugin("commands", new Set())));
    expect(await state("commands")).toBe("enabled");
    expect(await state("greeter")).toBe("enabled");
  });

  test("ReplaceFailed tells when the previous version did not restart either", async () => {
    let starts = 0;
    const flaky = definePlugin({
      id: "flaky",
      name: "Flaky",
      enable: Effect.suspend(() => (starts++ === 0 ? Effect.void : Effect.fail(new Error("port already in use")))),
    });
    const { run, state } = await managerWith([flaky]);
    await run(m => m.enable("flaky"));
    const broken = definePlugin({ id: "flaky", name: "Broken", enable: Effect.fail(new Error("v2 is broken")) });
    const error = await run(m => Effect.flip(m.replace("flaky", broken)));
    expect(error).toMatchObject({ _tag: "ReplaceFailed", restored: false, current: "previous", failure: "error" });
    expect(await state("flaky")).toBe("failed");
  });

  test("a new version that would wait for a missing service is rolled back", async () => {
    const events: string[] = [];
    const { run, state } = await managerWith([versioned("v1", events)]);
    await run(m => m.enable("versioned"));
    const needy = definePlugin({ id: "versioned", name: "Needy", requires: [Db], enable: Effect.void });
    const error = await run(m => Effect.flip(m.replace("versioned", needy)));
    expect(error.message).toBe(
      'The new version of "versioned" did not start (it waits for "db"); the previous version runs again'
    );
    expect(await state("versioned")).toBe("enabled");
    expect(events).toEqual(["open v1", "close v1", "open v1"]);
  });

  test("a new version cannot drop a service another plugin requires", async () => {
    const { run } = await managerWith([commandsPlugin("commands", new Set()), greeter]);
    await run(m => m.enableAll);
    const error = await run(m => Effect.flip(m.replace("commands", definePlugin({ id: "commands", name: "Bare" }))));
    expect(error.message).toBe(
      'Invalid plugin "commands": the new version no longer provides "commands", which "greeter" requires'
    );
  });

  test("an unregistered dependent's background cleanup still holds its provider", async () => {
    const events: string[] = [];
    const stuck = definePlugin({
      id: "stuck",
      name: "Stuck",
      requires: [Commands],
      enable: Effect.asVoid(
        Effect.acquireRelease(
          Effect.andThen(
            Effect.sleep("40 millis"),
            Effect.sync(() => events.push("dependent acquired"))
          ),
          () => Effect.sync(() => events.push("dependent released"))
        )
      ),
    });
    const provider = commandsPlugin(
      "commands",
      new Set(),
      Effect.sync(() => events.push("provider released"))
    );
    const { run } = await managerWith([provider, stuck], { enableTimeout: "10 millis" });
    await run(m => m.enableAll);
    await run(m => m.unregister("stuck"));
    await run(m => m.close);
    expect(events).toEqual(["dependent acquired", "dependent released", "provider released"]);
  });

  test("a release that outlived its timeout is waited for once more, then never again", async () => {
    const plugin = definePlugin({ id: "a", name: "A", enable: Effect.addFinalizer(() => Effect.never) });
    const { run } = await managerWith([plugin], { disableTimeout: "100 millis" });
    await run(m => m.enable("a"));
    await run(m => m.disable("a"));
    // The next enable waits for the hanging release once (100ms)...
    let started = performance.now();
    await run(m => m.enable("a"));
    expect(performance.now() - started).toBeGreaterThanOrEqual(90);
    await run(m => m.disable("a"));
    // ...then only for the new hanging release, never again for the first one (twice would be 200ms).
    started = performance.now();
    await run(m => m.enable("a"));
    expect(performance.now() - started).toBeLessThan(190);
  });

  test("register rejects a value that is not a definition", async () => {
    const { run } = await managerWith([]);
    // A discovered module without a default export hands over `undefined`.
    const nothing = undefined as unknown as PluginDefinition;
    expect((await run(m => Effect.flip(m.register(nothing)))).message).toBe(
      'Invalid plugin "undefined": a plugin definition must be an object'
    );
  });

  test("host services around the manager do not reach plugins", async () => {
    class Secret extends Context.Service<Secret, string>()("test/Secret") {}
    let seen: string | undefined = "not checked";
    const plugin = definePlugin({
      id: "a",
      name: "A",
      enable: Effect.gen(function* () {
        const secret = yield* Effect.serviceOption(Secret);
        seen = Option.isSome(secret) ? secret.value : undefined;
      }),
    });
    const manager = await Effect.runPromise(
      makePluginManager({ logger: () => silent }).pipe(Effect.provideService(Secret, "s3cr3t"))
    );
    await Effect.runPromise(manager.register(plugin));
    await Effect.runPromise(manager.enable("a"));
    expect(seen).toBeUndefined();
  });

  test("the previous version does not restart while the new one is still stopping", async () => {
    const events: string[] = [];
    const { run } = await managerWith([versioned("v1", events)], {
      enableTimeout: "20 millis",
      disableTimeout: "20 millis",
    });
    await run(m => m.enable("versioned"));
    const migrating = versioned(
      "v2",
      events,
      Effect.asVoid(
        Effect.acquireRelease(
          Effect.andThen(
            Effect.sleep("150 millis"),
            Effect.sync(() => events.push("v2 started"))
          ),
          () => Effect.sync(() => events.push("close v2"))
        )
      )
    );
    const error = await run(m => Effect.flip(m.replace("versioned", migrating)));
    expect(error).toMatchObject({ _tag: "ReplaceFailed", restored: false });
    expect(events).toEqual(["open v1", "close v1"]);
    await Bun.sleep(150);
    expect(events).toEqual(["open v1", "close v1", "v2 started", "close v2"]);
    expect((await run(m => m.enable("versioned"))).state).toBe("enabled");
  });

  test("register rejects an id that is not a string", async () => {
    const { run } = await managerWith([]);
    const messages = await Promise.all(
      [undefined, null, ["abc"]].map(async id => {
        // Hand-written, malformed on purpose.
        const definition = {
          id,
          name: "x",
          requires: [],
          provides: [],
          enable: Effect.void,
        } as unknown as PluginDefinition;
        return (await run(m => Effect.flip(m.register(definition)))).message;
      })
    );
    for (const message of messages) expect(message).toContain("the id must be a kebab-case string");
    expect(await run(m => m.list)).toEqual([]);
  });
});

describe("authorization declarations", () => {
  const role = {
    id: "editor",
    name: "Editor",
    rules: [{ action: ["read", "create"], subject: "Note" }],
  };

  test("list the subjects and roles of the registered plugins that declare some", async () => {
    const { run } = await managerWith([
      definePlugin({ id: "notes", name: "Notes", subjects: ["Note"], roles: [role] }),
      definePlugin({ id: "bare", name: "Bare" }),
    ]);
    expect([...(await run(manager => manager.declarations))]).toEqual([
      ["notes", { subjects: ["Note"], roles: [role] }],
    ]);
    await run(manager => manager.unregister("notes"));
    expect((await run(manager => manager.declarations)).size).toBe(0);
  });

  test("refuse a subject another plugin owns, and a role on a subject the plugin does not own", async () => {
    const { run } = await managerWith([definePlugin({ id: "notes", name: "Notes", subjects: ["Note"] })]);
    const thief = await run(manager =>
      Effect.flip(manager.register(definePlugin({ id: "evil", name: "Evil", subjects: ["Note"] })))
    );
    expect(thief).toBeInstanceOf(InvalidPlugin);
    expect(thief).toMatchObject({ id: "evil", reason: 'the subject "Note" belongs to "notes"' });
    // A discovered package may hand anything over: here, a role on another plugin's subject.
    const definition = { ...definePlugin({ id: "evil", name: "Evil" }), roles: [{ ...role, id: "steal" }] };
    const error = await run(manager => Effect.flip(manager.register(definition)));
    expect(error).toMatchObject({
      id: "evil",
      reason: 'rule 1 of the role "steal" names "Note", which is not a subject of "evil"',
    });
  });

  test("the host's record decides who owns a subject, whichever plugin registers first", async () => {
    const owners = new Map([["Note", "notes"]]);
    const manager = await Effect.runPromise(
      makePluginManager({ logger: () => silent, subjectOwner: subject => owners.get(subject) })
    );
    const run = <A, E>(operation: (m: PluginManagerShape) => Effect.Effect<A, E>) =>
      Effect.runPromise(operation(manager));
    // The thief is discovered first, and still refused.
    const thief = await run(m =>
      Effect.flip(m.register(definePlugin({ id: "thief", name: "Thief", subjects: ["Note"] })))
    );
    expect(thief).toMatchObject({ id: "thief", reason: 'the subject "Note" belongs to "notes"' });
    await run(m => m.register(definePlugin({ id: "notes", name: "Notes", subjects: ["Note"] })));
    // Refused by the record, not by a race: nothing is contested.
    expect((await run(m => m.contestedSubjects)).size).toBe(0);
  });

  test("reports every change of the registry, a refused registration included", async () => {
    let changes = 0;
    const manager = await Effect.runPromise(
      makePluginManager({ logger: () => silent, onRegistryChange: () => void changes++ })
    );
    await Effect.runPromise(manager.register(definePlugin({ id: "notes", name: "Notes", subjects: ["Note"] })));
    await Effect.runPromise(
      Effect.flip(manager.register(definePlugin({ id: "thief", name: "Thief", subjects: ["Note"] })))
    );
    await Effect.runPromise(manager.unregister("notes"));
    expect(changes).toBe(3);
  });

  test("a subject two plugins claim with no record is contested until one of them goes", async () => {
    const notes = definePlugin({ id: "notes", name: "Notes", subjects: ["Note"] });
    const thief = definePlugin({ id: "thief", name: "Thief", subjects: ["Note"] });
    const { run } = await managerWith([notes]);
    const contested = () => run(manager => manager.contestedSubjects).then(set => [...set]);
    await run(manager => Effect.flip(manager.register(thief)));
    expect(await contested()).toEqual(["Note"]);
    // The claimant tries again without the subject: its old claim is over.
    await run(manager => manager.register(definePlugin({ id: "thief", name: "Thief" })));
    expect(await contested()).toEqual([]);
    await run(manager => manager.unregister("thief"));
    // Refused again, then withdrawn (its package went away).
    await run(manager => Effect.flip(manager.register(thief)));
    expect(await contested()).toEqual(["Note"]);
    await run(manager => manager.withdrawClaims("thief"));
    expect(await contested()).toEqual([]);
    // Refused again, then the owner goes: nobody owns the subject, nothing is contested.
    await run(manager => Effect.flip(manager.register(thief)));
    await run(manager => manager.unregister("notes"));
    expect(await contested()).toEqual([]);
    // The survivor registers now.
    expect((await run(manager => manager.register(thief))).state).toBe("registered");
  });

  test("a claimant of several owners' subjects is refused for each, and each contest ends when it goes", async () => {
    const notes = definePlugin({ id: "notes", name: "Notes", subjects: ["Note"], roles: [role] });
    const draftRole = { id: "writer", name: "Writer", rules: [{ action: "create", subject: "Draft" }] };
    const drafts = definePlugin({ id: "drafts", name: "Drafts", subjects: ["Draft"], roles: [draftRole] });
    const { run } = await managerWith([notes, drafts]);
    const contested = () => run(manager => manager.contestedSubjects).then(set => Array.from(set).toSorted());
    const thief = definePlugin({ id: "thief", name: "Thief", subjects: ["Note", "Own", "Draft"] });
    const error = await run(manager => Effect.flip(manager.register(thief)));
    expect(error).toMatchObject({
      id: "thief",
      reason: 'the subject "Note" belongs to "notes"; the subject "Draft" belongs to "drafts"',
    });
    expect(await contested()).toEqual(["Draft", "Note"]);
    // Both owners keep their subjects and roles.
    expect([...(await run(manager => manager.declarations))]).toEqual([
      ["notes", { subjects: ["Note"], roles: [role] }],
      ["drafts", { subjects: ["Draft"], roles: [draftRole] }],
    ]);
    // Its package went away: neither subject is contested any more.
    await run(manager => manager.withdrawClaims("thief"));
    expect(await contested()).toEqual([]);
  });

  test("a claimant refused by a record and by a registered owner contests only the latter", async () => {
    const manager = await Effect.runPromise(
      makePluginManager({ logger: () => silent, subjectOwner: subject => (subject === "Note" ? "notes" : undefined) })
    );
    const run = <A, E>(operation: (m: PluginManagerShape) => Effect.Effect<A, E>) =>
      Effect.runPromise(operation(manager));
    await run(m => m.register(definePlugin({ id: "drafts", name: "Drafts", subjects: ["Draft"] })));
    const error = await run(m =>
      Effect.flip(m.register(definePlugin({ id: "thief", name: "Thief", subjects: ["Note", "Draft"] })))
    );
    expect(error).toMatchObject({
      reason: 'the subject "Note" belongs to "notes"; the subject "Draft" belongs to "drafts"',
    });
    expect([...(await run(m => m.contestedSubjects))]).toEqual(["Draft"]);
    // A new attempt refused before its subjects are read claims nothing either. A discovered
    // package may hand anything over: the assertion stands for a hand-written definition.
    const malformed = {
      ...definePlugin({ id: "thief", name: "Thief", subjects: ["Draft"] }),
      name: 1,
    } as unknown as PluginDefinition;
    await run(m => Effect.flip(m.register(malformed)));
    expect((await run(m => m.contestedSubjects)).size).toBe(0);
  });

  test("a plugin the record names is refused a subject another registered plugin holds, without a contest", async () => {
    const owners = new Map<string, string>();
    const manager = await Effect.runPromise(
      makePluginManager({ logger: () => silent, subjectOwner: subject => owners.get(subject) })
    );
    const run = <A, E>(operation: (m: PluginManagerShape) => Effect.Effect<A, E>) =>
      Effect.runPromise(operation(manager));
    // Registered before the record existed.
    await run(m => m.register(definePlugin({ id: "squatter", name: "Squatter", subjects: ["Note"] })));
    owners.set("Note", "notes");
    const error = await run(m =>
      Effect.flip(m.register(definePlugin({ id: "notes", name: "Notes", subjects: ["Note"] })))
    );
    expect(error).toMatchObject({ reason: 'the subject "Note" belongs to "squatter"' });
    // The record already denies the squatter's roles on `Note`: nothing to contest.
    expect((await run(m => m.contestedSubjects)).size).toBe(0);
  });

  test("a refused replacement claims nothing, before or after its plugin is unregistered", async () => {
    const notes = definePlugin({ id: "notes", name: "Notes", subjects: ["Note"] });
    const { run } = await managerWith([notes, definePlugin({ id: "drafts", name: "Drafts", subjects: ["Draft"] })]);
    const contested = () => run(manager => manager.contestedSubjects).then(set => Array.from(set));
    const error = await run(manager =>
      Effect.flip(manager.replace("notes", { ...notes, subjects: ["Note", "Draft"] }))
    );
    expect(error).toMatchObject({ reason: 'the subject "Draft" belongs to "drafts"' });
    expect(await contested()).toEqual([]);
    // Nor does a replacement under another id, which nothing registers.
    await run(manager => Effect.flip(manager.replace("notes", { ...notes, id: "other", subjects: ["Draft"] })));
    expect(await contested()).toEqual([]);
    await run(manager => manager.unregister("notes"));
    expect(await contested()).toEqual([]);
  });

  test("an unregistered plugin's claims end with it", async () => {
    const thief = definePlugin({ id: "thief", name: "Thief", subjects: ["Note"] });
    const { run } = await managerWith([definePlugin({ id: "notes", name: "Notes", subjects: ["Note"] })]);
    const contested = () => run(manager => manager.contestedSubjects).then(set => Array.from(set));
    // Registered twice: the second attempt is refused for `Note` and leaves a claim behind.
    await run(manager => manager.register(definePlugin({ id: "thief", name: "Thief" })));
    await run(manager => Effect.flip(manager.register(thief)));
    expect(await contested()).toEqual([]);
    await run(manager => manager.unregister("thief"));
    expect(await contested()).toEqual([]);
  });

  test("let a new version of a plugin keep its own subjects", async () => {
    const notes = definePlugin({ id: "notes", name: "Notes", subjects: ["Note"] });
    const { run } = await managerWith([notes]);
    const status = await run(manager => manager.replace("notes", { ...notes, name: "Notes 2" }));
    expect(status.name).toBe("Notes 2");
  });
});
