/**
 * Plugin discovery and hot install.
 *
 * A plugin package declares itself in its `package.json`
 * (`"ntplatform": { "id": "greeter", "plugin": "./src/plugin.ts" }`) and its module default-exports
 * a `definePlugin(...)` definition. The loader finds such packages in a plugins directory and among
 * the host's dependencies, imports them and registers them in the {@link PluginManager}. It can
 * install, upgrade and uninstall packages while the host runs, and watch the plugins directory to
 * do so on its own.
 *
 * Trust: importing a module runs its code with the host's privileges. Only packages on the
 * allowlist are imported; the allowlist is checked against the manifest before any code runs.
 *
 * Limits of reloading (see `bun.ts`): an upgrade drops the package's own modules from the module
 * cache and imports them again. Modules outside the package directory (`effect`, the SDK, the
 * package's dependencies installed elsewhere) stay cached and shared. Old module instances are
 * freed only once nothing references them: timers, listeners or globals a plugin sets outside its
 * scope keep them, and their code, alive. Top-level code runs again on each upgrade, and
 * module-level state starts over. The manager matches services by key string, so a dependent keeps
 * working with a reloaded provider as long as the service's shape does not change. The watcher
 * does not see changes made through a symbolic link to a directory outside the plugins directory.
 *
 * @module
 */
import { dirname, join, relative, resolve, sep } from "node:path";
import type { Logger, PluginDefinition } from "@neotamia/ntplatform-sdk";
import { Cause, Context, Duration, Effect, Layer, Option, Queue, Result, Schema, type Scope, Semaphore } from "effect";
import {
  DuplicatePlugin,
  type InvalidPlugin,
  PluginManager,
  type PluginStatus,
  type ServiceConflict,
  UnknownPlugin,
} from "../manager";
import { type FileSystemError, InvalidManifest, InvalidPluginExport, type LoadError, NotAllowed } from "./errors";
import { ModuleImporter, PluginFiles } from "./ports";
import { declaresPlugin, decodeDefinition, decodeManifest } from "./schema";

/**
 * Plugins the host trusts. A package is loaded when its declared id is listed in `ids`, or when its
 * real path is one of `paths` or below one of them. Anything else is refused.
 *
 * An id only says what a package claims to be: list ids when whoever can write to the plugin
 * sources is trusted, and paths to trust a location instead.
 */
export interface PluginAllowlist {
  readonly ids?: readonly string[];
  readonly paths?: readonly string[];
}

export interface PluginLoaderOptions {
  /** Directory whose sub-directories (and `@scope/*` sub-directories) are plugin packages. */
  readonly directory?: string;
  /** `package.json` of the host: its `dependencies` that declare a plugin are loaded too. */
  readonly hostPackage?: string;
  readonly allow: PluginAllowlist;
  /** Defaults to JSON lines on the console. */
  readonly logger?: Logger;
  /** Quiet period the watcher waits for before it applies changes. Defaults to 200 ms. */
  readonly watchDebounce?: Duration.Input;
}

/** A plugin package the loader installed. */
export interface PluginPackage {
  readonly id: string;
  readonly name: string;
  readonly version?: string;
  /** Directory the package was installed from. */
  readonly path: string;
  /** Real path of that directory. */
  readonly root: string;
  /** Real path of the plugin module. */
  readonly module: string;
}

export interface LoadFailure {
  /** Package directory, or the source that could not be read. */
  readonly path: string;
  readonly error: LoadError | DuplicatePlugin | InvalidPlugin | ServiceConflict | FileSystemError;
}

export interface DiscoveryReport {
  /** Plugins registered by this discovery, in the `registered` state. */
  readonly installed: readonly PluginStatus[];
  /** Packages that were not loaded. They do not prevent the others from loading. */
  readonly failed: readonly LoadFailure[];
}

export interface PluginLoaderShape {
  /**
   * Loads and registers every plugin of the configured sources. It does not enable them: run the
   * manager's `enableAll` next, which enables providers before the plugins that require them.
   */
  readonly discover: Effect.Effect<DiscoveryReport>;
  /** Loads the plugin package at `path`, registers it and enables it. */
  readonly install: (
    path: string
  ) => Effect.Effect<PluginStatus, LoadError | DuplicatePlugin | InvalidPlugin | ServiceConflict>;
  /**
   * Loads the code of an installed plugin again and swaps it in, in the state the plugin was in.
   * When the new code cannot be loaded or registered, the previous version stays.
   */
  readonly upgrade: (
    id: string
  ) => Effect.Effect<PluginStatus, LoadError | UnknownPlugin | InvalidPlugin | ServiceConflict>;
  /** Disables an installed plugin, unregisters it and drops its modules. Its files stay on disk. */
  readonly uninstall: (id: string) => Effect.Effect<void, UnknownPlugin>;
  readonly packages: Effect.Effect<readonly PluginPackage[]>;
  /**
   * Watches the plugins directory until the scope closes: a new package is installed, a changed
   * one upgraded, a removed one uninstalled. Does nothing without a `directory`.
   */
  readonly watch: Effect.Effect<void, FileSystemError, Scope.Scope>;
}

export class PluginLoader extends Context.Service<PluginLoader, PluginLoaderShape>()("ntplatform/PluginLoader") {
  static layer(
    options: PluginLoaderOptions
  ): Layer.Layer<PluginLoader, never, PluginManager | PluginFiles | ModuleImporter> {
    return Layer.effect(PluginLoader, makePluginLoader(options));
  }
}

interface Installed {
  readonly package: PluginPackage;
  readonly definition: PluginDefinition;
}

/** What the manifest tells about a package, before any of its code runs. */
type Candidate = Omit<PluginPackage, "name">;

const HostManifest = Schema.Struct({
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

export const makePluginLoader = (
  options: PluginLoaderOptions
): Effect.Effect<PluginLoaderShape, never, PluginManager | PluginFiles | ModuleImporter> =>
  Effect.gen(function* () {
    const manager = yield* PluginManager;
    const files = yield* PluginFiles;
    const modules = yield* ModuleImporter;
    const log = options.logger ?? consoleLogger;
    const installed = new Map<string, Installed>();
    const lock = yield* Semaphore.make(1);
    const serialized = lock.withPermits(1);
    const debounce = Duration.fromInputUnsafe(options.watchDebounce ?? "200 millis");
    const allowedIds = new Set(options.allow.ids ?? []);
    // Real paths, so that a symbolic link cannot move a package into an allowed directory.
    const allowedRoots = yield* Effect.forEach(options.allow.paths ?? [], path =>
      files.realPath(resolve(path)).pipe(Effect.map(Option.getOrElse(() => resolve(path))))
    );

    /** Reads and checks a package's manifest. None when the package declares no plugin. */
    const readCandidate = (path: string): Effect.Effect<Option.Option<Candidate>, InvalidManifest | NotAllowed> =>
      Effect.gen(function* () {
        const invalid = (reason: string) => new InvalidManifest({ path, reason });
        const root = yield* files.realPath(path);
        if (Option.isNone(root)) return yield* invalid("the directory does not exist");
        const json = yield* files
          .readJson(join(root.value, "package.json"))
          .pipe(Effect.mapError(() => invalid("package.json is missing or is not valid JSON")));
        if (!declaresPlugin(json)) return Option.none();
        const manifest = yield* decodeManifest(json).pipe(Effect.mapError(error => invalid(error.message)));
        const { id } = manifest.ntplatform;
        const module = yield* files.realPath(resolve(root.value, manifest.ntplatform.plugin));
        if (Option.isNone(module)) return yield* invalid("ntplatform.plugin does not exist");
        if (!isWithin(module.value, root.value)) return yield* invalid("ntplatform.plugin points outside the package");
        if (!allowedIds.has(id) && !allowedRoots.some(allowed => isWithin(root.value, allowed))) {
          return yield* new NotAllowed({ id, path });
        }
        return Option.some({
          id,
          path,
          root: root.value,
          module: module.value,
          ...(manifest.version === undefined ? {} : { version: manifest.version }),
        });
      });

    /** Runs the package's code, from disk, and checks what it exports. */
    const importDefinition = (candidate: Candidate): Effect.Effect<PluginDefinition, LoadError> =>
      Effect.gen(function* () {
        const invalid = (reason: string) => new InvalidPluginExport({ path: candidate.module, reason });
        yield* modules.evict(candidate.root);
        const namespace = yield* modules.load(candidate.module);
        const exported =
          typeof namespace === "object" && namespace !== null && "default" in namespace ? namespace.default : undefined;
        const definition = yield* decodeDefinition(exported).pipe(
          Effect.mapError(error => invalid(`the default export is not a plugin definition: ${error.message}`))
        );
        if (definition.id !== candidate.id) {
          return yield* invalid(`it exports plugin "${definition.id}", package.json declares "${candidate.id}"`);
        }
        return definition;
      }).pipe(Effect.tapError(() => modules.evict(candidate.root)));

    const ensureNew = (id: string): Effect.Effect<void, DuplicatePlugin> =>
      Effect.gen(function* () {
        const registered = Option.isSome(yield* Effect.option(manager.status(id)));
        if (registered || installed.has(id)) return yield* new DuplicatePlugin({ id });
      });

    /** Loads and registers a new package. None when the package declares no plugin. */
    const add = (
      path: string
    ): Effect.Effect<Option.Option<PluginStatus>, LoadError | DuplicatePlugin | InvalidPlugin | ServiceConflict> =>
      Effect.gen(function* () {
        const candidate = yield* readCandidate(path);
        if (Option.isNone(candidate)) return Option.none();
        yield* ensureNew(candidate.value.id);
        const definition = yield* importDefinition(candidate.value);
        const status = yield* manager
          .register(definition)
          .pipe(Effect.tapError(() => modules.evict(candidate.value.root)));
        installed.set(definition.id, { package: { ...candidate.value, name: definition.name }, definition });
        log.info("plugin installed", { plugin: definition.id, path });
        return Option.some(status);
      });

    /** Puts a re-registered plugin back in the state it was in. */
    const restore = (id: string, previous: Option.Option<PluginStatus>): Effect.Effect<void> => {
      if (Option.isNone(previous)) return Effect.void;
      const { state } = previous.value;
      // A failed plugin gets another chance with the new code; a waiting one waits again. The status
      // does not tell an explicit disable from a shutdown (`disableAll`): a disabled plugin is kept
      // off explicitly, so a plugin upgraded between `disableAll` and `enableAll` stays off.
      const operation =
        state === "registered" ? Effect.void : state === "disabled" ? manager.disable(id) : manager.enable(id);
      // The plugin was registered just before, under the loader's lock.
      return Effect.asVoid(Effect.orDie(operation));
    };

    const install = (path: string) =>
      Effect.gen(function* () {
        const absolute = resolve(path);
        const status = yield* add(absolute);
        if (Option.isNone(status)) {
          return yield* new InvalidManifest({ path: absolute, reason: "package.json has no ntplatform field" });
        }
        // Registered just before, under the loader's lock.
        return yield* Effect.orDie(manager.enable(status.value.id));
      });

    const upgrade = (id: string) =>
      Effect.gen(function* () {
        const current = installed.get(id);
        if (!current) return yield* new UnknownPlugin({ id });
        const found = yield* readCandidate(current.package.path);
        if (Option.isNone(found)) {
          return yield* new InvalidManifest({
            path: current.package.path,
            reason: "package.json has no ntplatform field",
          });
        }
        const candidate = found.value;
        if (candidate.id !== id) {
          return yield* new InvalidManifest({
            path: candidate.path,
            reason: `package.json now declares plugin "${candidate.id}" instead of "${id}"`,
          });
        }
        const definition = yield* importDefinition(candidate);
        const previous = yield* Effect.option(manager.status(id));
        yield* Effect.ignore(manager.unregister(id));
        const registered = yield* Effect.result(manager.register(definition));
        if (Result.isFailure(registered)) {
          // The previous version's modules left the cache, but its definition still holds them.
          yield* Effect.ignore(manager.register(current.definition));
          yield* restore(id, previous);
          return yield* registered.failure;
        }
        installed.set(id, { package: { ...candidate, name: definition.name }, definition });
        yield* restore(id, previous);
        log.info("plugin upgraded", { plugin: id, path: candidate.path });
        return yield* Effect.orDie(manager.status(id));
      }).pipe(
        Effect.catchTag("DuplicatePlugin", error =>
          // Only reachable if the plugin was registered again between unregister and register,
          // which the loader's lock prevents for plugins it installed.
          Effect.die(error)
        )
      );

    const uninstall = (id: string) =>
      Effect.gen(function* () {
        const current = installed.get(id);
        if (!current) return yield* new UnknownPlugin({ id });
        yield* Effect.ignore(manager.unregister(id));
        installed.delete(id);
        yield* modules.evict(current.package.root);
        log.info("plugin uninstalled", { plugin: id, path: current.package.path });
      });

    /** Package directories of the plugins directory, `@scope/name` ones included. */
    const listDirectory = (directory: string): Effect.Effect<string[], FileSystemError> =>
      Effect.gen(function* () {
        const paths: string[] = [];
        for (const name of yield* files.readDirectory(directory)) {
          if (name.startsWith(".")) continue;
          if (!name.startsWith("@")) {
            paths.push(join(directory, name));
            continue;
          }
          for (const scoped of yield* files.readDirectory(join(directory, name))) {
            if (!scoped.startsWith(".")) paths.push(join(directory, name, scoped));
          }
        }
        return paths;
      });

    const listDependencies = (hostPackage: string): Effect.Effect<string[], FileSystemError | InvalidManifest> =>
      Effect.gen(function* () {
        const json = yield* files.readJson(hostPackage);
        const manifest = yield* Schema.decodeUnknownEffect(HostManifest)(json).pipe(
          Effect.mapError(error => new InvalidManifest({ path: hostPackage, reason: error.message }))
        );
        return Object.keys(manifest.dependencies ?? {}).map(name => join(dirname(hostPackage), "node_modules", name));
      });

    // Only the loader's own messages are logged: an `ImportFailed` keeps the plugin's error in `cause`.
    // A tagged error's name is its tag.
    const report = (path: string, error: Error) =>
      log.warn("plugin not loaded", { path, error: error.name, reason: error.message });

    const discover = Effect.gen(function* () {
      const failed: LoadFailure[] = [];
      const statuses: PluginStatus[] = [];
      const sources: { readonly path: string; readonly list: Effect.Effect<string[], LoadFailure["error"]> }[] = [];
      if (options.directory !== undefined) {
        const directory = resolve(options.directory);
        sources.push({ path: directory, list: listDirectory(directory) });
      }
      if (options.hostPackage !== undefined) {
        const hostPackage = resolve(options.hostPackage);
        sources.push({ path: hostPackage, list: listDependencies(hostPackage) });
      }
      const seen = new Set<string>();
      for (const source of sources) {
        const paths = yield* Effect.result(source.list);
        if (Result.isFailure(paths)) {
          failed.push({ path: source.path, error: paths.failure });
          continue;
        }
        for (const path of paths.success) {
          // The same package can be both in the directory and a dependency of the host.
          const root = yield* files.realPath(path);
          if (Option.isSome(root) && seen.has(root.value)) continue;
          if (Option.isSome(root)) seen.add(root.value);
          const added = yield* Effect.result(add(path));
          if (Result.isFailure(added)) failed.push({ path, error: added.failure });
          else if (Option.isSome(added.success)) statuses.push(added.success.value);
        }
      }
      for (const { path, error } of failed) report(path, error);
      log.info("plugins discovered", { installed: statuses.length, failed: failed.length });
      return { installed: statuses, failed };
    });

    /** Applies the changes of the plugins directory to the packages whose top directory changed. */
    const reconcile = (directory: string, changed: ReadonlySet<string>): Effect.Effect<void> =>
      Effect.gen(function* () {
        const listed = yield* Effect.result(listDirectory(directory));
        if (Result.isFailure(listed)) return report(directory, listed.failure);
        const present = new Set(listed.success);
        const fromDirectory = [...installed.values()].filter(({ package: { path } }) => isWithin(path, directory));
        const touched = (path: string) => changed.has(relative(directory, path).split(sep)[0] ?? "");
        let added = false;
        for (const { package: plugin } of fromDirectory) {
          if (present.has(plugin.path) && !touched(plugin.path)) continue;
          if (present.has(plugin.path)) {
            const candidate = yield* Effect.result(readCandidate(plugin.path));
            // A manifest being edited can be invalid for a moment: keep the running version.
            if (Result.isFailure(candidate)) {
              report(plugin.path, candidate.failure);
              continue;
            }
            if (Option.isSome(candidate.success) && candidate.success.value.id === plugin.id) {
              const upgraded = yield* Effect.result(serialized(upgrade(plugin.id)));
              if (Result.isFailure(upgraded)) report(plugin.path, upgraded.failure);
              continue;
            }
          }
          // Removed, no longer a plugin, or now another plugin: the new one is added below.
          yield* Effect.ignore(serialized(uninstall(plugin.id)));
        }
        for (const path of present) {
          if (!touched(path) || [...installed.values()].some(({ package: plugin }) => plugin.path === path)) continue;
          const result = yield* Effect.result(serialized(add(path)));
          if (Result.isFailure(result)) report(path, result.failure);
          else if (Option.isSome(result.success)) added = true;
        }
        // Providers before the plugins that require them, as at boot.
        if (added) yield* manager.enableAll;
      }).pipe(
        // The watcher must outlive a defect in one batch.
        Effect.catchCause(cause =>
          Effect.sync(() =>
            log.error("plugin watcher batch failed", { directory, error: errorName(Cause.squash(cause)) })
          )
        )
      );

    const watch = Effect.gen(function* () {
      if (options.directory === undefined) return;
      const directory = resolve(options.directory);
      const changes = yield* Queue.unbounded<string>();
      yield* files.watch(directory, path => {
        const top = path.split(sep)[0];
        if (top !== undefined && top !== "" && !top.startsWith(".")) Queue.offerUnsafe(changes, top);
      });
      /** Changed top directories, once no change came for the debounce period. */
      const batch = Effect.gen(function* () {
        const changed = new Set([yield* Queue.take(changes)]);
        for (;;) {
          const next = yield* Effect.timeoutOption(Queue.take(changes), debounce);
          if (Option.isNone(next)) return changed;
          changed.add(next.value);
        }
      });
      yield* Effect.forkScoped(Effect.forever(Effect.flatMap(batch, changed => reconcile(directory, changed))));
      log.info("watching plugins", { directory });
    });

    return {
      discover: serialized(discover),
      install: path => serialized(install(path)),
      upgrade: id => serialized(upgrade(id)),
      uninstall: id => serialized(uninstall(id)),
      packages: Effect.sync(() => [...installed.values()].map(entry => entry.package)),
      watch,
    };
  });

function isWithin(path: string, directory: string): boolean {
  return path === directory || path.startsWith(directory.endsWith(sep) ? directory : directory + sep);
}

const writeLog = (level: "info" | "warn" | "error") => (message: string, data?: Readonly<Record<string, unknown>>) =>
  console[level](
    JSON.stringify({ time: new Date().toISOString(), level, component: "plugin-loader", message, ...data })
  );

const consoleLogger: Logger = { info: writeLog("info"), warn: writeLog("warn"), error: writeLog("error") };

/** Name of an unexpected error, without its message, which may carry arbitrary data. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
