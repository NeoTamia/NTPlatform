import { describe, expect, test } from "bun:test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PluginLoaderShape } from "@neotamia/ntplatform-core/discovery";
import { Clock, Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import {
  eventually,
  greeterSource,
  manifest,
  paths,
  pluginPackage,
  recorder,
  setup,
  stopped,
  ticker,
  ticks,
  useTemporaryDirectory,
  writeGreeter,
  writeListener,
  writePackage,
} from "./support/plugins";

useTemporaryDirectory();

/** A loader with the greeter (and the listener, if asked) discovered and enabled. */
async function running({ listener = false } = {}) {
  await writeGreeter("hello");
  if (listener) await writeListener();
  const harness = await setup();
  await harness.run(loader => loader.discover);
  await harness.run((_, manager) => manager.enableAll);
  return harness;
}

const greeterFile = (file: string) => join(paths.plugins, "greeter", "src", file);

/**
 * A loader where `race(operation)` runs the operation with a clock that pauses where a failure is
 * dated, while a discovery waits for the lock, and returns how many failures that discovery saw
 * when it started: a failure recorded once the lock is released comes too late.
 */
async function racing() {
  let seen: number[] = [];
  let failuresNow: (() => Promise<number>) | undefined;
  const harness = await setup(
    {},
    {
      files: bun => ({
        ...bun,
        readDirectory: listed =>
          listed === paths.plugins
            ? Effect.andThen(
                Effect.promise(async () => seen.push((await failuresNow?.()) ?? 0)),
                bun.readDirectory(listed)
              )
            : bun.readDirectory(listed),
      }),
    }
  );
  const { run } = harness;
  failuresNow = async () => (await run(loader => loader.failures)).length;
  const real = Effect.runSync(
    Effect.gen(function* () {
      return yield* Clock.Clock;
    })
  );
  const slow: Clock.Clock = {
    currentTimeMillisUnsafe: () => real.currentTimeMillisUnsafe(),
    currentTimeMillis: Effect.andThen(
      Effect.promise(() => Bun.sleep(20)),
      real.currentTimeMillis
    ),
    currentTimeNanosUnsafe: () => real.currentTimeNanosUnsafe(),
    currentTimeNanos: real.currentTimeNanos,
    monotonicTimeNanosUnsafe: () => real.monotonicTimeNanosUnsafe(),
    monotonicTimeNanos: real.monotonicTimeNanos,
    sleep: duration => real.sleep(duration),
  };
  const race = async <A, E>(operation: (loader: PluginLoaderShape) => Effect.Effect<A, E>) => {
    seen = [];
    await Promise.all([
      run(loader => operation(loader).pipe(Effect.provideService(Clock.Clock, slow))),
      run(loader => loader.discover),
    ]);
    return seen;
  };
  return { ...harness, race };
}

describe("install and uninstall", () => {
  test("installs and enables a package, then releases its resources and its modules", async () => {
    const path = await pluginPackage(join(paths.tmp, "dropped", "hot"), "hot", { prelude: ticker("hotTicks") });
    const { events, run, state } = await setup();

    expect(await run(loader => loader.install(path))).toMatchObject({ id: "hot", state: "enabled" });
    expect(events).toEqual(["hot open"]);
    expect(await stopped("hotTicks")).toBe(false);

    await run(loader => loader.uninstall("hot"));
    expect(events).toEqual(["hot open", "hot close"]);
    expect(await state("hot")).toBe("absent");
    expect(await run(loader => loader.packages)).toEqual([]);
    // Releasing the modules closed the timer their top-level code started.
    expect(ticks("hotTicks")).toBeGreaterThan(0);
    await eventually(() => stopped("hotTicks"));
  });

  test("refuses to install a plugin twice", async () => {
    const path = await pluginPackage(join(paths.tmp, "dropped", "twice"));
    const { run } = await setup();
    await run(loader => loader.install(path));
    expect(await run(loader => Effect.flip(loader.install(path)))).toMatchObject({ _tag: "DuplicatePlugin" });
  });

  test("an error thrown later by a plugin module goes to the logger, not to the process", async () => {
    const path = await pluginPackage(join(paths.tmp, "dropped", "late"), "late", {
      prelude: `setTimeout(() => { throw new Error("late"); }, 5);`,
    });
    const { logs, run } = await setup();
    await run(loader => loader.install(path));
    await Bun.sleep(30);
    expect(logs).toContainEqual({
      level: "error",
      message: "plugin module error",
      data: { plugin: "late", error: "Error" },
    });
  });
});

describe("upgrade", () => {
  test("loads the new code, relative imports included, and its dependents follow", async () => {
    const { events, run, state } = await running({ listener: true });
    expect(events).toEqual(["greeter open hello", "listener heard hello"]);

    await writeGreeter("bonjour");
    expect(await run(loader => loader.upgrade("greeter"))).toMatchObject({ id: "greeter", state: "enabled" });
    expect(events.slice(2)).toEqual(["greeter close hello", "greeter open bonjour", "listener heard bonjour"]);
    expect(await state("listener")).toBe("enabled");
  });

  test("keeps an explicit disable, and a shutdown is not one", async () => {
    await pluginPackage(join(paths.plugins, "quiet"));
    await pluginPackage(join(paths.plugins, "busy"));
    const { run, state } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await run((_, manager) => manager.disable("quiet"));
    await run((_, manager) => manager.disableAll);

    await run(loader => loader.upgrade("quiet"));
    await run(loader => loader.upgrade("busy"));
    await run((_, manager) => manager.enableAll);
    expect(await state("quiet")).toBe("disabled");
    expect(await state("busy")).toBe("enabled");
  });

  test("gives a failed plugin another chance", async () => {
    await writePackage(join(paths.plugins, "flaky"), {
      "package.json": manifest("flaky"),
      "src/plugin.ts": recorder("flaky", { body: `yield* Effect.fail(new Error("not configured"));` }),
    });
    const { events, run, state } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    expect(await state("flaky")).toBe("failed");

    await pluginPackage(join(paths.plugins, "flaky"));
    expect(await run(loader => loader.upgrade("flaky"))).toMatchObject({ state: "enabled" });
    expect(events).toEqual(["flaky open", "flaky close", "flaky open"]);
  });

  test("code that cannot be loaded leaves the previous version running", async () => {
    const { events, run, state } = await running();
    await writeFile(greeterFile("plugin.ts"), "export default {};");
    expect(await run(loader => Effect.flip(loader.upgrade("greeter")))).toMatchObject({ _tag: "InvalidPluginExport" });
    expect(await state("greeter")).toBe("enabled");
    expect(events).toEqual(["greeter open hello"]);
  });

  test("a version rejected at registration does not stop the previous one", async () => {
    const { events, run, state } = await running();
    // The new version claims a service that the host reserves for itself.
    await writeFile(
      greeterFile("plugin.ts"),
      greeterSource().replace("provides: [Greeter]", "provides: [Greeter, Probe]")
    );
    expect(await run(loader => Effect.flip(loader.upgrade("greeter")))).toMatchObject({ _tag: "ServiceConflict" });
    expect(await state("greeter")).toBe("enabled");
    expect(events).toEqual(["greeter open hello"]);
  });

  test("a version that fails to enable is rolled back to the previous one", async () => {
    const { events, run, state } = await running({ listener: true });
    await writeGreeter("broken", { enable: `yield* Effect.fail(new Error("no config"));` });
    expect(await run(loader => Effect.flip(loader.upgrade("greeter")))).toMatchObject({ _tag: "ReplaceFailed" });
    expect(await state("greeter")).toBe("enabled");
    expect(await state("listener")).toBe("enabled");
    expect(events.at(-1)).toBe("listener heard hello");

    await writeGreeter("fixed");
    await run(loader => loader.upgrade("greeter"));
    expect(events.at(-1)).toBe("listener heard fixed");
  });

  test("refuses a version that drops a service another plugin requires", async () => {
    const { events, run, state } = await running({ listener: true });
    await writeGreeter("solo", { provides: false });
    expect(await run(loader => Effect.flip(loader.upgrade("greeter")))).toMatchObject({ _tag: "InvalidPlugin" });
    expect(await state("greeter")).toBe("enabled");
    expect(await state("listener")).toBe("enabled");
    expect(events).toEqual(["greeter open hello", "listener heard hello"]);
  });

  test("rolls back a version that would wait for a missing service", async () => {
    const { events, run, state } = await running();
    await writeFile(
      greeterFile("plugin.ts"),
      greeterSource().replace("requires: [Probe]", 'requires: [Probe, Context.Service()("test/Missing")]')
    );
    expect(await run(loader => Effect.flip(loader.upgrade("greeter")))).toMatchObject({
      _tag: "ReplaceFailed",
      restored: true,
    });
    expect(await state("greeter")).toBe("enabled");
    expect(events.at(-1)).toBe("greeter open hello");
  });

  test("reports clearly an upgrade after which the previous version did not restart either", async () => {
    // The previous version fails on its second start, so the rollback cannot bring it back.
    await writePackage(join(paths.plugins, "once"), {
      "package.json": manifest("once"),
      "src/plugin.ts": recorder("once", {
        prelude: "let starts = 0;",
        body: 'if (++starts > 1) yield* Effect.fail(new Error("only once"));',
      }),
    });
    const { logs, run, state } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await writePackage(join(paths.plugins, "once"), {
      "src/plugin.ts": recorder("once", { body: 'yield* Effect.fail(new Error("broken"));' }),
    });

    const error = await run(loader => Effect.flip(loader.upgrade("once")));
    expect(error).toMatchObject({ _tag: "ReplaceFailed", restored: false });
    expect(await state("once")).toBe("failed");
    expect(logs).toContainEqual({
      level: "error",
      message: "plugin upgrade failed and the previous version did not restart",
      data: { plugin: "once", path: join(paths.plugins, "once") },
    });
    expect((await run(loader => loader.failures))[0]?.error.message).toContain("did not restart either");
  });

  test("keeps the date of a failed upgrade whose plugin fails with another error each time", async () => {
    const key = "ntplatformVaryingStarts";
    await writePackage(join(paths.plugins, "varying"), {
      "package.json": manifest("varying"),
      // Each load gets its number: the first one runs, every later one fails, with another error
      // type than the load before (the type is what the manager's message names).
      "src/plugin.ts": recorder("varying", {
        prelude: `const load = (Reflect.get(globalThis, "${key}") ?? 0) + 1;
        Reflect.set(globalThis, "${key}", load);`,
        body: `if (load > 1) yield* Effect.fail(load % 2 === 0 ? new TypeError("load") : new RangeError("load"));`,
      }),
    });
    const { run } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    const failures = await run(loader =>
      Effect.gen(function* () {
        const seen = [];
        for (const _ of [1, 2]) {
          const error = yield* Effect.flip(loader.upgrade("varying"));
          const [failure] = yield* loader.failures;
          seen.push({
            tag: error.name,
            reason: "reason" in error ? error.reason : "",
            since: failure?.since.getTime(),
          });
          yield* TestClock.adjust("1 minute");
        }
        return seen;
      }).pipe(Effect.provide(TestClock.layer()))
    );
    expect(failures.map(({ tag }) => tag)).toEqual(["ReplaceFailed", "ReplaceFailed"]);
    expect(failures[0]?.reason).not.toBe(failures[1]?.reason);
    expect(failures.map(({ since }) => since)).toEqual([0, 0]);
    Reflect.deleteProperty(globalThis, key);
  });

  test("refuses a package whose manifest now declares another id", async () => {
    const { run, state } = await running();
    await writeFile(join(paths.plugins, "greeter", "package.json"), manifest("renamed"));
    const error = await run(loader => Effect.flip(loader.upgrade("greeter")));
    expect(error).toMatchObject({
      _tag: "InvalidManifest",
      reason: expect.stringContaining('now declares plugin "renamed"'),
    });
    expect(await state("greeter")).toBe("enabled");
  });

  test.each([
    ["a dependency throws at load", `throw new Error("not yet"); export const greeting = "x";`],
    ["a relative import is missing", undefined],
    ["an imported binding is missing", `export const other = "x";`],
  ])("recovers once the file is fixed when %s", async (_, broken) => {
    const { events, run } = await running();
    if (broken === undefined)
      await writeFile(greeterFile("plugin.ts"), greeterSource().replace("./greeting", "./missing"));
    else await writeFile(greeterFile("greeting.ts"), broken);
    expect(await run(loader => Effect.flip(loader.upgrade("greeter")))).toMatchObject({ _tag: "ImportFailed" });
    expect(await run(loader => Effect.flip(loader.upgrade("greeter")))).toMatchObject({ _tag: "ImportFailed" });

    await writeGreeter("fixed");
    expect(await run(loader => loader.upgrade("greeter"))).toMatchObject({ state: "enabled" });
    expect(events.at(-1)).toBe("greeter open fixed");
  });

  test("uninstalling a plugin whose upgrade failed forgets that failure", async () => {
    const { run } = await running();
    await writeFile(greeterFile("greeting.ts"), "export const greeting = ;");
    expect(await run(loader => Effect.flip(loader.upgrade("greeter")))).toMatchObject({ _tag: "ImportFailed" });
    expect((await run(loader => loader.failures)).map(({ error }) => error.name)).toEqual(["ImportFailed"]);

    await run(loader => loader.uninstall("greeter"));
    expect(await run(loader => loader.failures)).toEqual([]);
  });

  test("records a failed install before the next operation runs", async () => {
    const path = join(paths.tmp, "dropped", "broken");
    await writePackage(path, { "package.json": manifest("broken"), "src/plugin.ts": `import "./missing";` });
    const { race } = await racing();
    expect(await race(loader => Effect.flip(loader.install(path)))).toEqual([1]);
  });

  test("records a failed upgrade before the next operation runs", async () => {
    await writeGreeter("hello");
    const { race, run } = await racing();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await writeFile(greeterFile("greeting.ts"), "export const greeting = ;");
    expect(await race(loader => Effect.flip(loader.upgrade("greeter")))).toEqual([1]);
  });

  test("an install that failed to import succeeds once the package is fixed", async () => {
    const path = join(paths.tmp, "dropped", "later");
    await writePackage(path, { "package.json": manifest("later"), "src/plugin.ts": `import "./missing";` });
    const { run } = await setup();
    expect(await run(loader => Effect.flip(loader.install(path)))).toMatchObject({ _tag: "ImportFailed" });
    await pluginPackage(path);
    expect(await run(loader => loader.install(path))).toMatchObject({ state: "enabled" });
    expect(await run(loader => loader.failures)).toEqual([]);
  });
});

describe("interruption", () => {
  test("an interrupted upgrade still completes, and its modules are released later", async () => {
    const { loader, run, state } = await running();
    await writePackage(join(paths.plugins, "greeter"), {
      "src/plugin.ts": `${ticker("slowTicks")}\n${greeterSource({ enable: `yield* Effect.sleep("60 millis");` })}`,
    });
    const upgrading = Effect.runFork(loader.upgrade("greeter"));
    await Bun.sleep(20);
    await Effect.runPromise(Fiber.interrupt(upgrading));
    expect(await state("greeter")).toBe("enabled");
    expect((await run(l => l.packages)).map(plugin => plugin.id)).toEqual(["greeter"]);

    await run(l => l.uninstall("greeter"));
    expect(await state("greeter")).toBe("absent");
    await eventually(() => stopped("slowTicks"));
  });

  test("an interrupted uninstall still completes", async () => {
    await pluginPackage(join(paths.plugins, "slow"), "slow", {
      body: `yield* Effect.addFinalizer(() => Effect.sleep("60 millis"));`,
    });
    const { loader, run, state } = await setup();
    await run(l => l.discover);
    await run((_, manager) => manager.enableAll);

    const uninstalling = Effect.runFork(loader.uninstall("slow"));
    await Bun.sleep(20);
    await Effect.runPromise(Fiber.interrupt(uninstalling));
    expect(await state("slow")).toBe("absent");
    expect(await run(l => l.packages)).toEqual([]);
  });
});

describe("loading", () => {
  test("an import that never finishes fails after the load timeout and releases what it loaded", async () => {
    const hung = await pluginPackage(join(paths.tmp, "dropped", "hung"), "hung", {
      prelude: `${ticker("hungTicks")}\nawait new Promise(() => {});`,
    });
    const fine = await pluginPackage(join(paths.tmp, "dropped", "fine"));
    const { run } = await setup({ loadTimeout: "100 millis" });

    const error = await run(loader => Effect.flip(loader.install(hung)));
    expect(error).toMatchObject({ _tag: "ImportFailed", cause: { _tag: "ImportTimeout", milliseconds: 100 } });
    expect(await stopped("hungTicks")).toBe(true);
    // The loader is free again.
    expect(await run(loader => loader.install(fine))).toMatchObject({ state: "enabled" });
  });

  test("keeps the fields of a definition, such as its migrations", async () => {
    const path = join(paths.tmp, "dropped", "migrated");
    await writePackage(path, {
      "package.json": manifest("migrated"),
      "src/plugin.ts": `
        import { definePlugin } from "@neotamia/ntplatform-sdk";
        export default definePlugin({ id: "migrated", name: "Migrated", migrations: "${join(path, "drizzle")}" });`,
    });
    const { run } = await setup();
    // The host has no migrator: a plugin that declares migrations cannot start.
    expect(await run(loader => loader.install(path))).toMatchObject({
      state: "failed",
      failure: { reason: "migration" },
    });
  });

  test("the plugin module is not the main module of its graph", async () => {
    const path = await pluginPackage(join(paths.tmp, "dropped", "modest"), "modest", {
      prelude: `Reflect.set(globalThis, "modestMain", import.meta.main);`,
    });
    const { run } = await setup();
    await run(loader => loader.install(path));
    expect(Reflect.get(globalThis, "modestMain")).toBe(false);
  });
});

/** A greeter whose release outlives the manager's disable timeout, with a ticker named `name`. */
const slowGreeter = (name: string, greeting: string) =>
  writePackage(join(paths.plugins, "greeter"), {
    "package.json": manifest("greeter"),
    "src/greeting.ts": `export const greeting = "${greeting}";`,
    "src/plugin.ts": `${ticker(name)}\n${greeterSource({
      enable: `yield* Effect.addFinalizer(() => Effect.andThen(Effect.sleep("200 millis"), Effect.sync(() => probe.record("released " + greeting))));`,
    })}`,
  });

const slowSetup = () => setup({ releaseDelay: "400 millis" }, { disableTimeout: "50 millis" });

describe("releasing", () => {
  test("keeps the modules of the previous version for the release delay after an upgrade", async () => {
    await slowGreeter("firstTicks", "first");
    const { events, run } = await slowSetup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);

    await slowGreeter("secondTicks", "second");
    await run(loader => loader.upgrade("greeter"));
    expect(await stopped("firstTicks")).toBe(false);
    await eventually(() => events.includes("released first"));
    await eventually(() => stopped("firstTicks"));
    expect(await stopped("secondTicks")).toBe(false);
  });

  test("keeps the modules of an uninstalled plugin for the release delay", async () => {
    await slowGreeter("goneTicks", "gone");
    const { events, run } = await slowSetup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);

    await run(loader => loader.uninstall("greeter"));
    expect(await stopped("goneTicks")).toBe(false);
    await eventually(() => events.includes("released gone"));
    await eventually(() => stopped("goneTicks"));
  });

  test("keeps the modules of a new version that failed while it may still be stopping", async () => {
    await writeGreeter("hello");
    const { events, run, state } = await slowSetup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    // The new version fails to start, and its release outlives the manager's disable timeout.
    await writePackage(join(paths.plugins, "greeter"), {
      "src/plugin.ts": `${ticker("stoppingTicks")}\n${greeterSource({
        enable: `yield* Effect.addFinalizer(() => Effect.andThen(Effect.sleep("200 millis"), Effect.sync(() => probe.record("stopped"))));
        yield* Effect.fail(new Error("no config"));`,
      })}`,
    });

    expect(await run(loader => Effect.flip(loader.upgrade("greeter")))).toMatchObject({
      _tag: "ReplaceFailed",
      restored: false,
    });
    expect(await state("greeter")).toBe("failed");
    expect(await stopped("stoppingTicks")).toBe(false);
    await eventually(() => events.includes("stopped"));
    await eventually(() => stopped("stoppingTicks"));
  });
});
