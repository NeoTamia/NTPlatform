import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { PluginManager, makePluginManager, type PluginManagerShape } from "@neotamia/ntplatform-core";
import {
  BunPluginLoaderPorts,
  makePluginLoader,
  type PluginLoaderOptions,
  type PluginLoaderShape,
} from "@neotamia/ntplatform-core/discovery";
import type { Logger } from "@neotamia/ntplatform-sdk";
import { Context, Effect, Exit, Option, Scope } from "effect";

const silent: Logger = { info() {}, warn() {}, error() {} };

/** Host service the fixture plugins report to. They declare the same key, as an external plugin would. */
class Probe extends Context.Service<Probe, { readonly record: (event: string) => void }>()("test/Probe") {}

let tmp: string;
let plugins: string;

beforeEach(async () => {
  tmp = await realpath(await mkdtemp(join(tmpdir(), "ntplatform-discovery-")));
  plugins = join(tmp, "plugins");
  await mkdir(plugins);
  // Fixture packages resolve `effect` and the SDK from the core package, like plugins installed
  // next to a host share its copies.
  await symlink(join(import.meta.dir, "..", "..", "node_modules"), join(tmp, "node_modules"));
});

const scopes: Scope.Closeable[] = [];

afterEach(async () => {
  await Promise.all(scopes.splice(0).map(scope => Effect.runPromise(Scope.close(scope, Exit.void))));
  await rm(tmp, { recursive: true, force: true });
});

/** Writes a package: `files` maps paths relative to the package to their contents. */
async function writePackage(path: string, files: Readonly<Record<string, string>>): Promise<string> {
  await Promise.all(
    Object.entries(files).map(async ([file, contents]) => {
      await mkdir(dirname(join(path, file)), { recursive: true });
      await writeFile(join(path, file), contents);
    })
  );
  return path;
}

const manifest = (id: string, extra: Readonly<Record<string, unknown>> = {}) =>
  JSON.stringify({ name: id, version: "1.0.0", ntplatform: { id, plugin: "./src/plugin.ts" }, ...extra });

const probeKey = `class Probe extends Context.Service()("test/Probe") {}`;

/** A plugin that records when it is enabled and when its scope is released. */
const recorder = (id: string, prelude = "") => `
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Context, Effect } from "effect";
${prelude}
${probeKey}
export default definePlugin({
  id: "${id}",
  name: "${id}",
  requires: [Probe],
  enable: Effect.gen(function* () {
    const probe = yield* Probe;
    yield* Effect.acquireRelease(
      Effect.sync(() => probe.record("${id} open")),
      () => Effect.sync(() => probe.record("${id} close"))
    );
  }),
});
`;

const pluginPackage = (path: string, id: string = basename(path)) =>
  writePackage(path, { "package.json": manifest(id), "src/plugin.ts": recorder(id) });

/** Provides `Greeter`; its greeting comes from a relative module, to check that it reloads too. */
const writeGreeter = (greeting: string) =>
  writePackage(join(plugins, "greeter"), {
    "package.json": manifest("greeter"),
    "src/greeting.ts": `export const greeting = "${greeting}";`,
    "src/plugin.ts": `
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Context, Effect } from "effect";
import { greeting } from "./greeting";
${probeKey}
class Greeter extends Context.Service()("test/Greeter") {}
export default definePlugin({
  id: "greeter",
  name: "Greeter",
  requires: [Probe],
  provides: [Greeter],
  enable: Effect.gen(function* () {
    const probe = yield* Probe;
    yield* Effect.acquireRelease(
      Effect.sync(() => probe.record("greeter open")),
      () => Effect.sync(() => probe.record("greeter close"))
    );
    return Context.make(Greeter, { greet: () => greeting });
  }),
});
`,
  });

/** Requires `Greeter` and records what it says. */
const writeListener = () =>
  writePackage(join(plugins, "listener"), {
    "package.json": manifest("listener"),
    "src/plugin.ts": `
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Context, Effect } from "effect";
${probeKey}
class Greeter extends Context.Service()("test/Greeter") {}
export default definePlugin({
  id: "listener",
  name: "Listener",
  requires: [Probe, Greeter],
  enable: Effect.gen(function* () {
    const probe = yield* Probe;
    const greeter = yield* Greeter;
    probe.record("listener heard " + greeter.greet());
  }),
});
`,
  });

/** A manager and a loader on Bun's filesystem, with the probe as host service. */
async function setup(options: Partial<PluginLoaderOptions> = {}) {
  const events: string[] = [];
  const manager = await Effect.runPromise(
    makePluginManager({ services: Context.make(Probe, { record: event => events.push(event) }), logger: () => silent })
  );
  const loader = await Effect.runPromise(
    makePluginLoader({
      directory: plugins,
      allow: { paths: [tmp] },
      logger: silent,
      watchDebounce: "30 millis",
      ...options,
    }).pipe(Effect.provideService(PluginManager, manager), Effect.provide(BunPluginLoaderPorts))
  );
  const run = <A, E>(operation: (loader: PluginLoaderShape, manager: PluginManagerShape) => Effect.Effect<A, E>) =>
    Effect.runPromise(operation(loader, manager));
  const state = async (id: string) => {
    const status = await run((_, m) => Effect.option(m.status(id)));
    return Option.isSome(status) ? status.value.state : "absent";
  };
  return { events, run, state };
}

/** Module cache entries of a package. */
const cachedModules = (root: string) => Object.keys(require.cache).filter(key => key.startsWith(root + sep));

/** Polls `check` until it holds, for the watcher's asynchronous reactions. */
async function eventually(check: () => Promise<boolean> | boolean, deadline = Date.now() + 3000): Promise<void> {
  if (await check()) return;
  if (Date.now() > deadline) throw new Error("condition not met in time");
  await Bun.sleep(20);
  return eventually(check, deadline);
}

describe("discovery", () => {
  test("loads the plugins of the directory and of the host dependencies", async () => {
    await pluginPackage(join(plugins, "alpha"));
    await pluginPackage(join(plugins, "@acme", "beta"));
    await writePackage(join(plugins, "library"), { "package.json": JSON.stringify({ name: "library" }) });
    const host = join(tmp, "host");
    await writePackage(host, {
      "package.json": JSON.stringify({ name: "host", dependencies: { gamma: "1.0.0", "left-pad": "1.0.0" } }),
    });
    await pluginPackage(join(host, "node_modules", "gamma"));
    await writePackage(join(host, "node_modules", "left-pad"), {
      "package.json": JSON.stringify({ name: "left-pad" }),
    });

    const { events, run } = await setup({ hostPackage: join(host, "package.json") });
    const report = await run(loader => loader.discover);
    expect(report.failed).toEqual([]);
    expect(report.installed.map(status => status.id).toSorted()).toEqual(["alpha", "beta", "gamma"]);
    expect(report.installed.every(status => status.state === "registered")).toBe(true);

    await run((_, manager) => manager.enableAll);
    expect(events.toSorted()).toEqual(["alpha open", "beta open", "gamma open"]);
  });

  test("reports invalid packages and loads the others", async () => {
    await pluginPackage(join(plugins, "good"));
    await writePackage(join(plugins, "bad-export"), {
      "package.json": manifest("bad-export"),
      "src/plugin.ts": `export default { id: "bad-export", name: "Bad" };`,
    });
    await writePackage(join(plugins, "bad-manifest"), {
      "package.json": JSON.stringify({ name: "bad-manifest", ntplatform: { id: "Bad_Id", plugin: "./src/plugin.ts" } }),
      "src/plugin.ts": "",
    });
    await writePackage(join(plugins, "throws"), {
      "package.json": manifest("throws"),
      "src/plugin.ts": `throw new Error("cannot start");`,
    });
    await writePackage(join(plugins, "impostor"), {
      "package.json": manifest("impostor"),
      "src/plugin.ts": recorder("someone-else"),
    });
    await writePackage(join(plugins, "escapes"), {
      "package.json": JSON.stringify({
        name: "escapes",
        ntplatform: { id: "escapes", plugin: "../good/src/plugin.ts" },
      }),
    });
    await mkdir(join(plugins, "stray"));

    const { run, state } = await setup();
    const report = await run(loader => loader.discover);
    expect(report.installed.map(status => status.id)).toEqual(["good"]);
    const failures = Object.fromEntries(
      report.failed.map(({ path, error }) => [basename(path), { tag: error.name, message: error.message }])
    );
    expect(failures).toMatchObject({
      "bad-export": { tag: "InvalidPluginExport", message: expect.stringContaining("is not a plugin definition") },
      "bad-manifest": { tag: "InvalidManifest", message: expect.stringContaining("kebab-case plugin id") },
      throws: { tag: "ImportFailed" },
      impostor: { tag: "InvalidPluginExport", message: expect.stringContaining('exports plugin "someone-else"') },
      escapes: { tag: "InvalidManifest", message: expect.stringContaining("outside the package") },
      stray: { tag: "InvalidManifest", message: expect.stringContaining("package.json is missing") },
    });
    expect(report.failed).toHaveLength(6);
    expect(await state("good")).toBe("registered");
  });
});

describe("allowlist", () => {
  test("refuses a plugin that is not listed before running its code", async () => {
    const marker = "ntplatformUnlistedRan";
    await pluginPackage(join(plugins, "listed"));
    await writePackage(join(plugins, "unlisted"), {
      "package.json": manifest("unlisted"),
      "src/plugin.ts": recorder("unlisted", `Reflect.set(globalThis, "${marker}", true);`),
    });

    const { run } = await setup({ allow: { ids: ["listed"] } });
    const report = await run(loader => loader.discover);
    expect(report.installed.map(status => status.id)).toEqual(["listed"]);
    expect(report.failed.map(({ error }) => error.message)).toEqual([
      `Plugin "unlisted" at "${join(plugins, "unlisted")}" is not on the allowlist`,
    ]);
    expect(Reflect.get(globalThis, marker)).toBeUndefined();
  });

  test("checks the real path, so a symbolic link cannot bring a package into an allowed directory", async () => {
    await pluginPackage(join(plugins, "inside"));
    await pluginPackage(join(tmp, "outside", "sneaky"));
    await symlink(join(tmp, "outside", "sneaky"), join(plugins, "sneaky"));

    const { run } = await setup({ allow: { paths: [plugins] } });
    const report = await run(loader => loader.discover);
    expect(report.installed.map(status => status.id)).toEqual(["inside"]);
    expect(report.failed.map(({ error }) => error.name)).toEqual(["NotAllowed"]);
  });
});

describe("hot install", () => {
  test("installs and enables a package, then uninstalls it and releases its resources", async () => {
    const path = await pluginPackage(join(tmp, "dropped", "hot"));
    const { events, run, state } = await setup();

    expect(await run(loader => loader.install(path))).toMatchObject({ id: "hot", state: "enabled" });
    expect(events).toEqual(["hot open"]);
    expect(cachedModules(path)).not.toEqual([]);

    await run(loader => loader.uninstall("hot"));
    expect(events).toEqual(["hot open", "hot close"]);
    expect(await state("hot")).toBe("absent");
    expect(await run(loader => loader.packages)).toEqual([]);
    expect(cachedModules(path)).toEqual([]);
  });

  test("refuses to install a plugin twice", async () => {
    const path = await pluginPackage(join(tmp, "dropped", "twice"));
    const { run } = await setup();
    await run(loader => loader.install(path));
    const error = await run(loader => Effect.flip(loader.install(path)));
    expect(error).toMatchObject({ _tag: "DuplicatePlugin" });
  });

  test("an upgrade loads the new code and its dependents follow", async () => {
    await writeGreeter("hello");
    await writeListener();
    const { events, run, state } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    expect(events).toEqual(["greeter open", "listener heard hello"]);

    await writeGreeter("bonjour");
    expect(await run(loader => loader.upgrade("greeter"))).toMatchObject({ id: "greeter", state: "enabled" });
    expect(events).toEqual([
      "greeter open",
      "listener heard hello",
      "greeter close",
      "greeter open",
      "listener heard bonjour",
    ]);
    expect(await state("listener")).toBe("enabled");
  });

  test("an upgrade keeps an explicit disable", async () => {
    await pluginPackage(join(plugins, "quiet"));
    const { events, run, state } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await run((_, manager) => manager.disable("quiet"));

    await pluginPackage(join(plugins, "quiet"));
    expect(await run(loader => loader.upgrade("quiet"))).toMatchObject({ state: "disabled" });
    await run((_, manager) => manager.enableAll);
    expect(await state("quiet")).toBe("disabled");
    expect(events).toEqual(["quiet open", "quiet close"]);
  });

  test("an upgrade gives a failed plugin another chance", async () => {
    await writePackage(join(plugins, "flaky"), {
      "package.json": manifest("flaky"),
      "src/plugin.ts": `
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Effect } from "effect";
export default definePlugin({ id: "flaky", name: "Flaky", enable: Effect.fail(new Error("not configured")) });
`,
    });
    const { events, run, state } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    expect(await state("flaky")).toBe("failed");

    await pluginPackage(join(plugins, "flaky"));
    expect(await run(loader => loader.upgrade("flaky"))).toMatchObject({ state: "enabled" });
    expect(events).toEqual(["flaky open"]);
  });

  test("a failed upgrade keeps the previous version running", async () => {
    await writeGreeter("hello");
    const { events, run, state } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);

    await writeFile(join(plugins, "greeter", "src", "plugin.ts"), "export default {};");
    const error = await run(loader => Effect.flip(loader.upgrade("greeter")));
    expect(error).toMatchObject({ _tag: "InvalidPluginExport" });
    expect(await state("greeter")).toBe("enabled");
    expect(events).toEqual(["greeter open"]);
  });
});

describe("watcher", () => {
  test("installs, upgrades and uninstalls the packages of the directory as they change", async () => {
    const { events, run, state } = await setup();
    const scope = await Effect.runPromise(Scope.make());
    scopes.push(scope);
    await run(loader => Scope.provide(loader.watch, scope));

    await writeGreeter("hello");
    await eventually(async () => (await state("greeter")) === "enabled");

    await writeListener();
    await eventually(() => events.includes("listener heard hello"));

    await writeGreeter("salut");
    await eventually(() => events.includes("listener heard salut"));

    await rm(join(plugins, "greeter"), { recursive: true });
    await eventually(async () => (await state("greeter")) === "absent");
    expect(events.at(-1)).toBe("greeter close");
    expect(await state("listener")).toBe("waiting");
  });
});
