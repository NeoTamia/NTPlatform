import { describe, expect, test } from "bun:test";
import { DuplicatePlugin, PluginManager, makePluginManager, type PluginManagerShape } from "@neotamia/ntplatform-core";
import { Plugin, definePlugin, type Logger, type PluginDefinition } from "@neotamia/ntplatform-sdk";
import { Context, type Duration, Effect, Schedule } from "effect";

const silent: Logger = { info() {}, warn() {}, error() {} };

/** A manager with the given plugins registered, and a helper to run its operations. */
async function managerWith(plugins: readonly PluginDefinition[], enableTimeout: Duration.Input = "1 second") {
  const manager = await Effect.runPromise(makePluginManager({ logger: () => silent, enableTimeout }));
  await Effect.runPromise(Effect.forEach(plugins, manager.register, { discard: true }));
  const run = <A, E>(operation: (manager: PluginManagerShape) => Effect.Effect<A, E>) =>
    Effect.runPromise(operation(manager));
  const state = async (id: string) => (await run(m => m.status(id))).state;
  return { run, state };
}

/** A service a plugin provides to others. */
class Commands extends Context.Service<Commands, { readonly add: (name: string) => () => void }>()("commands") {}

function commandsPlugin(id: string, registry: Set<string>) {
  return definePlugin({
    id,
    name: "Commands",
    provides: [Commands],
    enable: Effect.succeed(
      Context.make(Commands, {
        add: name => {
          registry.add(name);
          return () => registry.delete(name);
        },
      })
    ),
  });
}

/** Adds a command while it is enabled; the command goes away with the plugin's scope. */
const greeter = definePlugin({
  id: "greeter",
  name: "Greeter",
  requires: [Commands],
  enable: Effect.gen(function* () {
    const commands = yield* Commands;
    const { id } = yield* Plugin;
    yield* Effect.acquireRelease(
      Effect.sync(() => commands.add(`${id}-hello`)),
      remove => Effect.sync(remove)
    );
  }),
});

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

  test("a failing enable releases what it acquired and reports the error", async () => {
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
    expect(await run(m => m.enable("a"))).toMatchObject({ state: "failed", error: "boom: socket closed" });
    expect(events).toEqual(["released"]);
  });

  test("an enable that hangs is interrupted and released", async () => {
    const events: string[] = [];
    const plugin = definePlugin({
      id: "a",
      name: "A",
      enable: Effect.gen(function* () {
        yield* Effect.addFinalizer(() => Effect.sync(() => events.push("released")));
        yield* Effect.never;
      }),
    });
    const { run } = await managerWith([plugin], "20 millis");
    expect(await run(m => m.enable("a"))).toMatchObject({
      state: "failed",
      error: "enable did not finish within 20ms",
    });
    expect(events).toEqual(["released"]);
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

  test("enableAll skips plugins that were disabled explicitly", async () => {
    const { run, state } = await managerWith([definePlugin({ id: "a", name: "A" })]);
    await run(m => m.disable("a"));
    await run(m => m.enableAll);
    expect(await state("a")).toBe("disabled");
  });

  test("operations on an unknown plugin fail with UnknownPlugin", async () => {
    const { run } = await managerWith([]);
    const error = await run(m => Effect.flip(m.enable("missing")));
    expect(error).toMatchObject({ _tag: "UnknownPlugin", message: 'Unknown plugin "missing"' });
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

  test("disabling a provider suspends its dependents, re-enabling it brings them back", async () => {
    const registry = new Set<string>();
    const { run } = await managerWith([commandsPlugin("commands", registry), greeter]);
    await run(m => m.enableAll);

    await run(m => m.disable("commands"));
    expect(await run(m => m.status("greeter"))).toMatchObject({ state: "disabled", suspendedBy: "commands" });
    expect(registry.size).toBe(0);

    await run(m => m.enable("commands"));
    expect(await run(m => m.status("greeter"))).toEqual({ id: "greeter", name: "Greeter", state: "enabled" });
    expect([...registry]).toEqual(["greeter-hello"]);
  });

  test("a suspended plugin disabled explicitly stays off when its provider returns", async () => {
    const registry = new Set<string>();
    const { run, state } = await managerWith([commandsPlugin("commands", registry), greeter]);
    await run(m => m.enableAll);
    await run(m => m.disable("commands"));
    await run(m => m.disable("greeter"));
    await run(m => m.enable("commands"));
    expect(await state("greeter")).toBe("disabled");
  });

  test("a plugin whose provider is missing fails with a clear error", async () => {
    const { run } = await managerWith([greeter]);
    expect(await run(m => m.enable("greeter"))).toMatchObject({
      state: "failed",
      error: 'requires "commands", which no enabled plugin provides',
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

  test("a plugin id can only be registered once", async () => {
    const { run } = await managerWith([definePlugin({ id: "a", name: "A" })]);
    const error = await run(m => Effect.flip(m.register(definePlugin({ id: "a", name: "Again" }))));
    expect(error).toBeInstanceOf(DuplicatePlugin);
  });

  test("unregistering a provider releases it and suspends its dependents until a replacement comes", async () => {
    const first = new Set<string>();
    const second = new Set<string>();
    const { run } = await managerWith([commandsPlugin("commands", first), greeter]);
    await run(m => m.enableAll);

    await run(m => m.unregister("commands"));
    expect(first.size).toBe(0);
    expect((await run(m => m.list)).map(plugin => plugin.id)).toEqual(["greeter"]);
    expect(await run(m => m.status("greeter"))).toMatchObject({ state: "disabled", suspendedBy: "commands" });

    await run(m => m.register(commandsPlugin("new-commands", second)));
    await run(m => m.enable("new-commands"));
    expect([...second]).toEqual(["greeter-hello"]);
  });
});

test("releasing the layer disables every plugin", async () => {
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
