/**
 * Plugin discovery and hot install.
 *
 * A plugin package declares itself in its `package.json`
 * (`"ntplatform": { "id": "greeter", "plugin": "./src/plugin.ts" }`, see
 * `@neotamia/ntplatform-sdk/manifest`) and its module default-exports a `definePlugin(...)`
 * definition. The loader finds such packages in a plugins directory and among the host's
 * dependencies, loads them and registers them in the {@link PluginManager}. It can install,
 * upgrade and uninstall packages while the host runs, and watch the plugins directory to do so on
 * its own. A package that only declares a `dashboard` is not the loader's business: it is skipped.
 *
 * Trust: importing a module runs its code with the host's privileges. Only packages on the
 * allowlist are imported; the allowlist is checked against the manifest before any code runs.
 *
 * Reloading: each load of a package gets fresh copies of its modules (see the `ModuleImporter`
 * port), released once the version they define no longer runs. Top-level code runs again on each
 * load, and module-level state starts over. The manager matches services by key string, so a
 * dependent keeps working with a reloaded provider as long as the service's shape does not change.
 *
 * @module
 */
import { join, relative, resolve, sep } from "node:path";
import type { Logger, PluginDefinition } from "@neotamia/ntplatform-sdk";
import { declaresPlugin, decodePluginPackage } from "@neotamia/ntplatform-sdk/manifest";
import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Result,
  Schema,
  type Scope,
  Semaphore,
} from "effect";
import {
  DuplicatePlugin,
  type InvalidPlugin,
  PluginManager,
  type PluginStatus,
  ReplaceFailed,
  type ServiceConflict,
  UnknownPlugin,
} from "../manager";
import {
  type FileSystemError,
  ImportFailed,
  InvalidManifest,
  InvalidPluginExport,
  type LoadError,
  NotAllowed,
} from "./errors";
import { type LoadedModule, ModuleImporter, PluginFiles } from "./ports";
import { decodeDefinition } from "./schema";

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
  /** Longest the watcher holds changes back while they keep coming. Defaults to 2 seconds. */
  readonly watchMaxWait?: Duration.Input;
}

/** A plugin package the loader installed. */
export interface InstalledPackage {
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

export type InstallError = LoadError | DuplicatePlugin | InvalidPlugin | ServiceConflict;
export type UpgradeError = LoadError | UnknownPlugin | InvalidPlugin | ServiceConflict | ReplaceFailed;

export interface LoadFailure {
  /** Package directory, or the source that could not be read. */
  readonly path: string;
  readonly error: InstallError | UpgradeError | FileSystemError;
}

export interface DiscoveryReport {
  /** Plugins registered by this discovery, in the `registered` state. */
  readonly installed: readonly PluginStatus[];
  /** Packages that were not loaded. They do not prevent the others from loading. */
  readonly failed: readonly LoadFailure[];
}

export interface PluginLoaderShape {
  /**
   * Loads and registers every plugin of the configured sources that is not installed yet. It does
   * not enable them: run the manager's `enableAll` next.
   */
  readonly discover: Effect.Effect<DiscoveryReport>;
  /** Loads the plugin package at `path`, registers it and enables it. */
  readonly install: (path: string) => Effect.Effect<PluginStatus, InstallError>;
  /**
   * Loads the code of an installed plugin again and swaps it in with the manager's `replace`. When
   * the new code cannot be loaded, registered or enabled, the previous version keeps running.
   */
  readonly upgrade: (id: string) => Effect.Effect<PluginStatus, UpgradeError>;
  /** Disables an installed plugin, unregisters it and releases its modules. Its files stay on disk. */
  readonly uninstall: (id: string) => Effect.Effect<void, UnknownPlugin>;
  readonly packages: Effect.Effect<readonly InstalledPackage[]>;
  /** The last failure of each package path that failed and has not loaded since. */
  readonly failures: Effect.Effect<readonly LoadFailure[]>;
  /**
   * Watches the plugins directory until the scope closes: a new package is installed, a package
   * whose loaded files changed is upgraded, a removed one uninstalled. Does nothing without a
   * `directory`.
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
  readonly package: InstalledPackage;
  readonly module: LoadedModule;
  /**
   * Digest of each file this version was read from (real paths, its `package.json` included), to
   * tell a change of its code from a write that leaves it as it was.
   */
  readonly files: ReadonlyMap<string, string>;
  /**
   * Modules of newer versions that failed to start and may still be stopping in the background:
   * released with this version, once their release had time to finish.
   */
  readonly retired: readonly LoadedModule[];
}

/** Releases a version's modules and those of the versions it outlived. */
const releaseAll = (entry: Installed): Effect.Effect<void> =>
  Effect.forEach([entry.module, ...entry.retired], module => module.release, { discard: true });

/** What the manifest tells about a package, before any of its code runs. */
type Candidate = Omit<InstalledPackage, "name">;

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
    const failures = new Map<string, LoadFailure>();
    const lock = yield* Semaphore.make(1);
    // Like the manager's operations: an interrupted caller must not leave a plugin half swapped.
    const serialized = <A, E>(operation: Effect.Effect<A, E>) => lock.withPermits(1)(Effect.uninterruptible(operation));
    const debounce = Duration.toMillis(Duration.fromInputUnsafe(options.watchDebounce ?? "200 millis"));
    const maxWait = Duration.toMillis(Duration.fromInputUnsafe(options.watchMaxWait ?? "2 seconds"));
    const allowedIds = new Set(options.allow.ids ?? []);
    // Real paths, so that a symbolic link cannot move a package into an allowed directory.
    const allowedRoots = yield* Effect.forEach(options.allow.paths ?? [], path =>
      files.realPath(resolve(path)).pipe(Effect.map(Option.getOrElse(() => resolve(path))))
    );

    // Only the loader's own messages are logged, and the class of an import's cause: the cause
    // itself may carry anything, so it is kept in `failures` for the caller to show.
    const report = (failure: LoadFailure) => {
      const { path, error } = failure;
      failures.set(path, failure);
      log.warn("plugin not loaded", {
        path,
        error: error.name,
        reason: error.message,
        ...(error instanceof ImportFailed ? { cause: errorName(error.cause) } : {}),
      });
    };

    /** Reads and checks a package's manifest. None when the package declares no back-end plugin. */
    const readCandidate = (path: string): Effect.Effect<Option.Option<Candidate>, InvalidManifest | NotAllowed> =>
      Effect.gen(function* () {
        const invalid = (reason: string) => new InvalidManifest({ path, reason });
        const root = yield* files.realPath(path);
        if (Option.isNone(root)) return yield* invalid("the directory does not exist");
        const json = yield* files
          .readJson(join(root.value, "package.json"))
          .pipe(Effect.mapError(() => invalid("package.json is missing or is not valid JSON")));
        if (!declaresPlugin(json)) return Option.none();
        const manifest = yield* decodePluginPackage(json).pipe(Effect.mapError(error => invalid(error.message)));
        const { id, plugin } = manifest.ntplatform;
        // A dashboard-only package: the dashboard build reads it, not the loader.
        if (plugin === undefined) return Option.none();
        const declared = resolve(root.value, plugin);
        const module = yield* files.realPath(declared);
        if (Option.isNone(module)) return yield* invalid("ntplatform.plugin does not exist");
        if (!isWithin(module.value, root.value)) return yield* invalid("ntplatform.plugin points outside the package");
        // A directory would be resolved through its own `main` or `index`, which can lead outside.
        if (!(yield* files.isFile(module.value))) return yield* invalid("ntplatform.plugin must be a file");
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

    const requireCandidate = (path: string) =>
      readCandidate(path).pipe(
        Effect.flatMap(found =>
          Option.isSome(found)
            ? Effect.succeed(found.value)
            : Effect.fail(new InvalidManifest({ path, reason: "package.json declares no ntplatform.plugin" }))
        )
      );

    /** Runs the package's code, from disk, and checks what it exports. */
    const load = (
      candidate: Candidate
    ): Effect.Effect<{ readonly definition: PluginDefinition; readonly installed: Installed }, LoadError> =>
      Effect.gen(function* () {
        const module = yield* modules.load(candidate.module, error =>
          log.error("plugin module error", { plugin: candidate.id, error: errorName(error) })
        );
        const invalid = (reason: string) => new InvalidPluginExport({ path: candidate.module, reason });
        const namespace = module.namespace;
        const exported =
          typeof namespace === "object" && namespace !== null && "default" in namespace ? namespace.default : undefined;
        const definition = yield* decodeDefinition(exported).pipe(
          Effect.mapError(error => invalid(`the default export is not a plugin definition: ${error.message}`)),
          Effect.filterOrFail(
            ({ id }) => id === candidate.id,
            ({ id }) => invalid(`it exports plugin "${id}", package.json declares "${candidate.id}"`)
          ),
          Effect.tapError(() => module.release)
        );
        // Digests taken after the import: a write that lands during it is caught by the next one.
        const digests = yield* Effect.forEach([...module.files, join(candidate.root, "package.json")], file =>
          files.fingerprint(file).pipe(Effect.map(digest => [file, Option.getOrElse(digest, () => "")] as const))
        );
        return {
          definition,
          installed: { package: { ...candidate, name: definition.name }, module, files: new Map(digests), retired: [] },
        };
      });

    /** Loads and registers a new package. None when the package declares no back-end plugin. */
    const add = (path: string): Effect.Effect<Option.Option<PluginStatus>, InstallError> =>
      Effect.gen(function* () {
        const candidate = yield* readCandidate(path);
        if (Option.isNone(candidate)) return Option.none();
        const { id } = candidate.value;
        const registered = Option.isSome(yield* Effect.option(manager.status(id)));
        if (registered || installed.has(id)) return yield* new DuplicatePlugin({ id });
        const loaded = yield* load(candidate.value);
        const status = yield* manager
          .register(loaded.definition)
          .pipe(Effect.tapError(() => loaded.installed.module.release));
        installed.set(id, loaded.installed);
        failures.delete(path);
        log.info("plugin installed", { plugin: id, path });
        return Option.some(status);
      });

    const install = (path: string): Effect.Effect<PluginStatus, InstallError> =>
      Effect.gen(function* () {
        const absolute = resolve(path);
        const status = yield* add(absolute);
        if (Option.isNone(status)) {
          return yield* new InvalidManifest({ path: absolute, reason: "package.json declares no ntplatform.plugin" });
        }
        // Registered just before, under the loader's lock.
        return yield* Effect.orDie(manager.enable(status.value.id));
      });

    const upgrade = (id: string): Effect.Effect<PluginStatus, UpgradeError> =>
      Effect.gen(function* () {
        const current = installed.get(id);
        if (!current) return yield* new UnknownPlugin({ id });
        const candidate = yield* requireCandidate(current.package.path);
        if (candidate.id !== id) {
          return yield* new InvalidManifest({
            path: candidate.path,
            reason: `package.json now declares plugin "${candidate.id}" instead of "${id}"`,
          });
        }
        const loaded = yield* load(candidate);
        const previous = yield* Effect.option(manager.status(id));
        // Validated before anything stops; on any failure the previous version keeps running.
        yield* manager.replace(id, loaded.definition).pipe(
          Effect.tapError(error => {
            if (!(error instanceof ReplaceFailed) || error.restored) return loaded.installed.module.release;
            // The manager holds the previous definition again, so its modules stay loaded. The new
            // version may still be stopping: its modules stay until the next upgrade or uninstall,
            // so that its release is not cut short. The reason is the plugin's own error: it goes
            // to `failures`, not to the log.
            return Effect.sync(() => {
              installed.set(id, { ...current, retired: [...current.retired, loaded.installed.module] });
              log.error("plugin upgrade failed and the previous version did not restart", {
                plugin: id,
                path: candidate.path,
              });
            });
          })
        );
        installed.set(id, loaded.installed);
        yield* releaseAll(current);
        failures.delete(candidate.path);
        // `replace` restarts only a running plugin; a failed one gets another chance with new code.
        if (Option.isSome(previous) && previous.value.state === "failed") yield* Effect.ignore(manager.enable(id));
        log.info("plugin upgraded", { plugin: id, path: candidate.path });
        return yield* Effect.orDie(manager.status(id));
      });

    const uninstall = (id: string): Effect.Effect<void, UnknownPlugin> =>
      Effect.gen(function* () {
        const current = installed.get(id);
        if (!current) return yield* new UnknownPlugin({ id });
        yield* Effect.ignore(manager.unregister(id));
        installed.delete(id);
        yield* releaseAll(current);
        log.info("plugin uninstalled", { plugin: id, path: current.package.path });
      });

    /** Package directories of the plugins directory, `@scope/name` ones included. */
    const listDirectory = (directory: string): Effect.Effect<string[], FileSystemError> =>
      Effect.gen(function* () {
        const paths: string[] = [];
        for (const name of yield* files.readDirectory(directory)) {
          if (name.startsWith(".") || name === "node_modules") continue;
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
        const from = resolve(hostPackage, "..");
        return yield* Effect.forEach(Object.keys(manifest.dependencies ?? {}), name =>
          files.resolvePackage(name, from).pipe(
            // An unresolved dependency is reported at the path a flat install would use.
            Effect.map(Option.getOrElse(() => join(from, "node_modules", name)))
          )
        );
      });

    const isInstalledAt = (path: string, root: Option.Option<string>) =>
      [...installed.values()].some(
        ({ package: plugin }) => plugin.path === path || (Option.isSome(root) && plugin.root === root.value)
      );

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
          // The same package can be both in the directory and a dependency of the host, and a
          // second discovery finds the packages the first one installed.
          const root = yield* files.realPath(path);
          if ((Option.isSome(root) && seen.has(root.value)) || isInstalledAt(path, root)) continue;
          if (Option.isSome(root)) seen.add(root.value);
          const added = yield* Effect.result(add(path));
          if (Result.isFailure(added)) failed.push({ path, error: added.failure });
          else if (Option.isSome(added.success)) statuses.push(added.success.value);
        }
      }
      failed.forEach(report);
      log.info("plugins discovered", { installed: statuses.length, failed: failed.length });
      return { installed: statuses, failed };
    });

    /** Whether changes below a package altered what its installed version loaded. */
    const changedCode = (entry: Installed, changed: readonly string[]): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const { path, root } = entry.package;
        // The package directory itself: replaced, or a symbolic link switched to another release.
        if (changed.includes(path)) {
          const now = yield* files.realPath(path);
          if (Option.isNone(now) || now.value !== root) return true;
        }
        const loaded = new Set(
          changed.filter(file => isWithin(file, path)).map(file => join(root, relative(path, file)))
        );
        for (const file of loaded) {
          const recorded = entry.files.get(file);
          if (recorded === undefined) continue;
          const digest = yield* files.fingerprint(file);
          if (Option.getOrElse(digest, () => "") !== recorded) return true;
        }
        return false;
      });

    /** Applies a batch of changes of the plugins directory. */
    const reconcile = (directory: string, changes: readonly string[]): Effect.Effect<void> =>
      Effect.gen(function* () {
        const exists = Option.isSome(yield* files.realPath(directory));
        // The system watch goes with the directory: a directory created again is not watched.
        if (!exists) log.error("plugin watcher stopped", { directory, reason: "the directory was removed" });
        const listed = exists ? yield* Effect.result(listDirectory(directory)) : Result.succeed<string[]>([]);
        if (Result.isFailure(listed)) return report({ path: directory, error: listed.failure });
        const present = new Set(listed.success);
        const rescan = changes.includes("");
        const absolute = [...new Set(changes)].map(change => join(directory, change));
        // Only the packages that sit in a slot of the directory: one installed from a nested path
        // is not the watcher's to remove.
        const managed = [...installed.values()].filter(({ package: { path } }) => {
          const slot = isWithin(path, directory) ? slotOf(relative(directory, path)) : undefined;
          return slot !== undefined && join(directory, slot) === path;
        });
        for (const entry of managed) {
          const { id, path } = entry.package;
          if (present.has(path)) {
            if (!(yield* changedCode(entry, absolute))) continue;
            const candidate = yield* Effect.result(readCandidate(path));
            // A manifest being edited can be invalid for a moment: keep the running version.
            if (Result.isFailure(candidate)) {
              report({ path, error: candidate.failure });
              continue;
            }
            if (Option.isSome(candidate.success) && candidate.success.value.id === id) {
              const upgraded = yield* Effect.result(serialized(upgrade(id)));
              if (Result.isFailure(upgraded)) report({ path, error: upgraded.failure });
              continue;
            }
          }
          // Removed, no longer a plugin, or now another plugin: the new one is added below.
          yield* Effect.ignore(serialized(uninstall(id)));
        }
        for (const path of present) {
          const touched = rescan || absolute.some(change => isWithin(change, path) || isWithin(path, change));
          if (!touched || isInstalledAt(path, Option.none())) continue;
          const added = yield* Effect.result(serialized(add(path)));
          if (Result.isFailure(added)) report({ path, error: added.failure });
          else if (Option.isSome(added.success)) yield* Effect.ignore(manager.enable(added.success.value.id));
        }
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
      yield* files.watch(directory, {
        onChange: path => {
          // Dependencies and hidden directories (caches, VCS metadata) never hold loaded code.
          if (path.split(sep).some(segment => segment === "node_modules" || segment.startsWith("."))) return;
          Queue.offerUnsafe(changes, path);
        },
        onClose: error => {
          log.error("plugin watcher stopped", { directory, ...(error ? { error: errorName(error.cause) } : {}) });
          // Whatever happened to the directory, the next batch compares it with what runs.
          Queue.offerUnsafe(changes, "");
        },
      });
      /** Changes until none came for the debounce period, or for at most `maxWait`. */
      const batch = Effect.gen(function* () {
        const first = yield* Queue.take(changes);
        const batched = [first];
        const deadline = (yield* Clock.currentTimeMillis) + maxWait;
        for (;;) {
          const left = deadline - (yield* Clock.currentTimeMillis);
          if (left <= 0) return batched;
          const next = yield* Effect.timeoutOption(Queue.take(changes), Math.min(debounce, left));
          if (Option.isNone(next)) return batched;
          batched.push(next.value);
        }
      });
      yield* Effect.forkScoped(Effect.forever(Effect.flatMap(batch, batched => reconcile(directory, batched))));
      log.info("watching plugins", { directory });
    });

    return {
      discover: serialized(discover),
      install: path =>
        serialized(install(path)).pipe(
          Effect.tapError(error => Effect.sync(() => report({ path: resolve(path), error })))
        ),
      upgrade: id =>
        serialized(upgrade(id)).pipe(
          Effect.tapError(error =>
            Effect.sync(() => {
              const path = installed.get(id)?.package.path;
              if (path !== undefined) report({ path, error });
            })
          )
        ),
      uninstall: id => serialized(uninstall(id)),
      packages: Effect.sync(() => [...installed.values()].map(entry => entry.package)),
      failures: Effect.sync(() => [...failures.values()]),
      watch,
    };
  });

/** The package slot a path below the plugins directory belongs to: `name` or `@scope/name`. */
function slotOf(relativePath: string): string | undefined {
  const [first, second] = relativePath.split(sep);
  if (first === undefined || first === "") return undefined;
  if (!first.startsWith("@")) return first;
  return second === undefined ? undefined : join(first, second);
}

function isWithin(path: string, directory: string): boolean {
  return path === directory || path.startsWith(directory.endsWith(sep) ? directory : directory + sep);
}

/** Name of an unexpected error, without its message, which may carry arbitrary data. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

const writeLog = (level: "info" | "warn" | "error") => (message: string, data?: Readonly<Record<string, unknown>>) =>
  console[level](
    JSON.stringify({ time: new Date().toISOString(), level, component: "plugin-loader", message, ...data })
  );

const consoleLogger: Logger = { info: writeLog("info"), warn: writeLog("warn"), error: writeLog("error") };
