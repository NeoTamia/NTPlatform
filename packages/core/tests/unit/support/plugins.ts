/**
 * Fixture plugin packages, written as real files in a temporary directory, and a manager and a
 * loader on Bun's filesystem and module system to load them with.
 */
import { afterEach, beforeEach } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
  PluginManager,
  PluginMigrator,
  makePluginManager,
  type PluginManagerShape,
  type PluginMigratorShape,
} from "@neotamia/ntplatform-core";
import {
  makePluginLoader,
  PluginFiles,
  type PluginFilesShape,
  type PluginLoaderOptions,
  type PluginLoaderShape,
} from "@neotamia/ntplatform-core/discovery";
import { BunModuleImporter, BunPluginFiles } from "@neotamia/ntplatform-core/discovery/bun";
import type { Logger } from "@neotamia/ntplatform-sdk";
import { Context, type Duration, Effect, Exit, Option, Scope } from "effect";

/** Host service the fixture plugins report to. They declare the same key, as an external plugin would. */
export class Probe extends Context.Service<Probe, { readonly record: (event: string) => void }>()("test/Probe") {}

export const paths = { tmp: "", plugins: "" };
const scopes: Scope.Closeable[] = [];

/**
 * Registers the hooks that give each test a fresh temporary directory: in the system's (often a
 * tmpfs), or `onDisk`, below the worktree, for what depends on a real filesystem (inode reuse).
 */
export function useTemporaryDirectory({ onDisk = false } = {}): void {
  beforeEach(async () => {
    const base = onDisk ? join(import.meta.dir, "..", "..", "..", "node_modules", ".cache") : tmpdir();
    await mkdir(base, { recursive: true });
    paths.tmp = await realpath(await mkdtemp(join(base, "ntplatform-discovery-")));
    paths.plugins = join(paths.tmp, "plugins");
    await mkdir(paths.plugins);
    // Fixture packages resolve `effect` and the SDK from the core package, like plugins installed
    // next to a host share its copies.
    await symlink(join(import.meta.dir, "..", "..", "..", "node_modules"), join(paths.tmp, "node_modules"));
  });
  afterEach(async () => {
    await Promise.all(scopes.splice(0).map(scope => Effect.runPromise(Scope.close(scope, Exit.void))));
    await rm(paths.tmp, { recursive: true, force: true });
  });
}

/** A scope closed after the test. */
export async function testScope(): Promise<Scope.Closeable> {
  const scope = await Effect.runPromise(Scope.make());
  scopes.push(scope);
  return scope;
}

/** Writes a package: `files` maps paths relative to the package to their contents. */
export async function writePackage(path: string, files: Readonly<Record<string, string>>): Promise<string> {
  await Promise.all(
    Object.entries(files).map(async ([file, contents]) => {
      await mkdir(dirname(join(path, file)), { recursive: true });
      await writeFile(join(path, file), contents);
    })
  );
  return path;
}

export const manifest = (id: string, ntplatform: Readonly<Record<string, unknown>> = {}) =>
  JSON.stringify({ name: id, version: "1.0.0", ntplatform: { id, plugin: "./src/plugin.ts", ...ntplatform } });

const probeKey = `class Probe extends Context.Service()("test/Probe") {}`;

/**
 * A plugin module that records when it is enabled and when its scope is released. `prelude` is
 * top-level code; `body` runs in `enable` after the probe is acquired.
 */
export const recorder = (id: string, { prelude = "", body = "", fields = "" } = {}) => `
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Context, Effect } from "effect";
${prelude}
${probeKey}
export default definePlugin({
  id: "${id}",
  name: "${id}",
  requires: [Probe],
  ${fields}
  enable: Effect.gen(function* () {
    const probe = yield* Probe;
    yield* Effect.acquireRelease(
      Effect.sync(() => probe.record("${id} open")),
      () => Effect.sync(() => probe.record("${id} close"))
    );
    ${body}
  }),
});
`;

export const pluginPackage = (
  path: string,
  id: string = basename(path),
  options: Parameters<typeof recorder>[1] = {}
) => writePackage(path, { "package.json": manifest(id), "src/plugin.ts": recorder(id, options) });

/**
 * Provides `Greeter`; its greeting comes from a relative module, to check that it reloads too.
 * `provides: false` writes a version that no longer provides it; `enable` replaces the end of
 * `enable`.
 */
export const greeterSource = ({ provides = true, enable = "" } = {}) => `
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Context, Effect } from "effect";
import { greeting } from "./greeting";
${probeKey}
class Greeter extends Context.Service()("test/Greeter") {}
export default definePlugin({
  id: "greeter",
  name: "Greeter",
  requires: [Probe],
  provides: ${provides ? "[Greeter]" : "[]"},
  enable: Effect.gen(function* () {
    const probe = yield* Probe;
    yield* Effect.acquireRelease(
      Effect.sync(() => probe.record("greeter open " + greeting)),
      () => Effect.sync(() => probe.record("greeter close " + greeting))
    );
    ${enable}
    ${provides ? "return Context.make(Greeter, { greet: () => greeting });" : ""}
  }),
});
`;

export const writeGreeter = (greeting: string, options: Parameters<typeof greeterSource>[0] = {}) =>
  writePackage(join(paths.plugins, "greeter"), {
    "package.json": manifest("greeter"),
    "src/greeting.ts": `export const greeting = "${greeting}";`,
    "src/plugin.ts": greeterSource(options),
  });

/** Requires `Greeter` and records what it says. */
export const writeListener = (path = join(paths.plugins, "listener")) =>
  writePackage(path, {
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

export interface LogLine {
  readonly level: "info" | "warn" | "error";
  readonly message: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

const bunFiles: PluginFilesShape = Effect.runSync(
  Effect.provide(
    Effect.gen(function* () {
      return yield* PluginFiles;
    }),
    BunPluginFiles
  )
);

/** A manager and a loader on Bun's filesystem, with the probe as host service. */
export async function setup(
  options: Partial<PluginLoaderOptions> = {},
  {
    disableTimeout = "1 second",
    migrationTimeout = "5 minutes",
    migrator,
    files: wrapFiles = shape => shape,
  }: {
    readonly disableTimeout?: Duration.Input;
    readonly migrationTimeout?: Duration.Input;
    /** Runs the plugins' migrations; without one, a plugin with migrations cannot start. */
    readonly migrator?: PluginMigratorShape;
    /** Wraps the Bun filesystem port, to observe what the loader asks of it. */
    readonly files?: (files: PluginFilesShape) => PluginFilesShape;
  } = {}
) {
  const events: string[] = [];
  const logs: LogLine[] = [];
  const capture = (level: LogLine["level"]) => (message: string, data?: Readonly<Record<string, unknown>>) =>
    logs.push({ level, message, ...(data === undefined ? {} : { data }) });
  const logger: Logger = { info: capture("info"), warn: capture("warn"), error: capture("error") };
  const silent: Logger = { info() {}, warn() {}, error() {} };
  const make = makePluginManager({
    services: Context.make(Probe, { record: event => events.push(event) }),
    logger: () => silent,
    disableTimeout,
    migrationTimeout,
  });
  const manager = await Effect.runPromise(
    migrator === undefined ? make : Effect.provideService(make, PluginMigrator, migrator)
  );
  // The loader lives as long as this scope, closed after the test.
  const loaderScope = await testScope();
  const loader = await Effect.runPromise(
    makePluginLoader({
      directory: paths.plugins,
      allow: { paths: [paths.tmp] },
      logger,
      watchDebounce: "30 millis",
      watchRecheck: "50 millis",
      releaseDelay: 0,
      retryDelay: "50 millis",
      ...options,
    }).pipe(
      Effect.provideService(PluginManager, manager),
      Effect.provideService(PluginFiles, wrapFiles(bunFiles)),
      Effect.provide(BunModuleImporter),
      Scope.provide(loaderScope)
    )
  );
  const run = <A, E>(operation: (loader: PluginLoaderShape, manager: PluginManagerShape) => Effect.Effect<A, E>) =>
    Effect.runPromise(operation(loader, manager));
  const state = async (id: string) => {
    const status = await run((_, m) => Effect.option(m.status(id)));
    return Option.isSome(status) ? status.value.state : "absent";
  };
  const watch = async () => {
    const scope = await testScope();
    await run(l => Scope.provide(l.watch, scope));
  };
  const close = () => Effect.runPromise(Scope.close(loaderScope, Exit.void));
  return { close, events, logs, loader, manager, run, state, watch };
}

/** Polls `check` until it holds, for the watcher's asynchronous reactions. */
export async function eventually(check: () => Promise<boolean> | boolean, deadline = Date.now() + 3000): Promise<void> {
  if (await check()) return;
  if (Date.now() > deadline) throw new Error("condition not met in time");
  await Bun.sleep(20);
  return eventually(check, deadline);
}

/** A counter that the fixture modules' top-level timers increment, to see whether they still run. */
export const ticks = (name: string): number => {
  const value: unknown = Reflect.get(globalThis, name);
  return typeof value === "number" ? value : 0;
};

/** Top-level code that increments `globalThis[name]` every 5 ms. */
export const ticker = (name: string) =>
  `setInterval(() => Reflect.set(globalThis, "${name}", (Reflect.get(globalThis, "${name}") ?? 0) + 1), 5);`;

/** Waits long enough for a ticker to tick if it still runs. */
export async function stopped(name: string): Promise<boolean> {
  const before = ticks(name);
  await Bun.sleep(40);
  return ticks(name) === before;
}
