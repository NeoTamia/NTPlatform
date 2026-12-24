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
 * port). Top-level code runs again on each load, and module-level state starts over. The manager
 * matches services by key string, so a dependent keeps working with a reloaded provider as long
 * as the service's shape does not change. A version's modules are released `releaseDelay` after
 * it stopped running, so that a release still running in the background is not cut short.
 *
 * Watching, and its limits:
 * - a package is reloaded when a file it loaded changes contents, or when it failed and then a
 *   file it read changes or a new file appears in it;
 * - files outside the package directory (`plugins/_shared/util.ts`) and in its `node_modules`
 *   are not watched: upgrade the package explicitly after changing them;
 * - a plugin that rewrites a file it imports is reloaded each time it does;
 * - operations run one at a time: while an upgrade migrates its database, the changes that come
 *   are applied in the next batch, once it is done.
 *
 * Never call the loader from a plugin's `enable` or finalizers: the operation would wait on the
 * one that is running it, as for the manager.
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
  Exit,
  Layer,
  Option,
  Queue,
  Result,
  Schedule,
  Schema,
  Scope,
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
  FileSystemError,
  ImportFailed,
  ImportTimeout,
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
  /**
   * How long importing a plugin module may take before it fails. Defaults to 30 seconds. It covers
   * the import only: an upgrade then waits for the manager's `replace`, which runs the new version's
   * migrations and may take up to twice the manager's `migrationTimeout`.
   */
  readonly loadTimeout?: Duration.Input;
  /**
   * How long a stopped version's modules are kept before they are released, for its release to
   * finish if it outlived the manager's `disableTimeout`. Defaults to 1 minute.
   */
  readonly releaseDelay?: Duration.Input;
  /** Quiet period the watcher waits for before it applies changes. Defaults to 200 ms. */
  readonly watchDebounce?: Duration.Input;
  /** Longest the watcher holds changes back while they keep coming. Defaults to 2 seconds. */
  readonly watchMaxWait?: Duration.Input;
  /**
   * How often the watcher checks that the directory it watches is still the same one (renamed,
   * removed, created again). Defaults to 1 second.
   */
  readonly watchRecheck?: Duration.Input;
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

/** A file that may have changed while it was read, so that no later state can be compared with it. */
const UNKNOWN = "?";
/** A file that could not be read. */
const MISSING = "";
/**
 * The coarse clock that stamps file writes can lag the precise one by a few milliseconds: a file
 * stamped up to this long before a read started may have been written during it.
 */
const CLOCK_SLACK = 10;

/** What a load, or an attempt to load, read from a package. */
interface Snapshot {
  /** Real path of the package directory. */
  readonly root: string;
  /** Digest of each file read (real paths, `package.json` included). */
  readonly read: ReadonlyMap<string, string>;
  /** The package's files once it was read: a file that appears later may be one it was missing. */
  readonly existing: ReadonlySet<string>;
}

interface Installed {
  readonly package: InstalledPackage;
  readonly module: LoadedModule;
  readonly snapshot: Snapshot;
  /** What the last failed upgrade read: set until an upgrade succeeds. */
  readonly retry?: Snapshot;
}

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
    /** What the last failed attempt read, for each package path that is not installed. */
    const attempts = new Map<string, Snapshot>();
    const lock = yield* Semaphore.make(1);
    // Like the manager's operations: an interrupted caller must not leave a plugin half swapped.
    const serialized = <A, E>(operation: Effect.Effect<A, E>) => lock.withPermits(1)(Effect.uninterruptible(operation));
    const loadTimeout = millis(options.loadTimeout, "30 seconds");
    const releaseDelay = millis(options.releaseDelay, "1 minute");
    const debounce = millis(options.watchDebounce, "200 millis");
    const maxWait = millis(options.watchMaxWait, "2 seconds");
    const recheck = millis(options.watchRecheck, "1 second");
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

    /** Released once a release that outlived the manager's timeout had time to finish. */
    const retire = (module: LoadedModule): Effect.Effect<void> =>
      Effect.asVoid(Effect.forkDetach(Effect.andThen(Effect.sleep(releaseDelay), module.release)));

    const digestOf = (file: string, startedAt?: number): Effect.Effect<string> =>
      files.fingerprint(file).pipe(
        Effect.map(found => {
          if (Option.isNone(found)) return MISSING;
          return startedAt !== undefined && found.value.modifiedAt >= startedAt - CLOCK_SLACK
            ? UNKNOWN
            : found.value.digest;
        })
      );

    /** What a read of a package that started at `startedAt` saw, for the files it read. */
    const snapshot = (root: string, startedAt: number, read: Iterable<string>): Effect.Effect<Snapshot> =>
      Effect.gen(function* () {
        // Only the package's own files: its dependencies are not watched, and are most of what it loads.
        const own = [...new Set(read)].filter(file => isWithin(file, root) && !ignored(file, root));
        const digests = yield* Effect.forEach(own, file =>
          digestOf(file, startedAt).pipe(Effect.map(digest => [file, digest] as const))
        );
        return { root, read: new Map(digests), existing: new Set(yield* files.listFiles(root)) };
      });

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

    /**
     * Runs the package's code, from disk, and checks what it exports. `read` collects the files
     * the attempt read, whether it succeeds or not.
     */
    const load = (
      candidate: Candidate,
      read: Set<string>
    ): Effect.Effect<{ readonly definition: PluginDefinition; readonly module: LoadedModule }, LoadError> =>
      Effect.gen(function* () {
        const module = yield* modules
          .load(candidate.module, error =>
            log.error("plugin module error", { plugin: candidate.id, error: errorName(error) })
          )
          .pipe(
            Effect.timeoutOrElse({
              duration: loadTimeout,
              orElse: () =>
                Effect.fail(
                  new ImportFailed({ path: candidate.module, cause: new ImportTimeout({ milliseconds: loadTimeout }) })
                ),
            }),
            Effect.tapError(error => Effect.sync(() => error.files?.forEach(file => read.add(file)))),
            // Nothing is swapped yet: a caller or a timeout may stop a load that hangs.
            Effect.interruptible
          );
        for (const file of yield* module.files) read.add(file);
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
        return { definition, module };
      });

    /**
     * Runs one attempt on the package at `path`, timed and recorded: on failure, `onFailure` gets
     * what the attempt read; on success, the snapshot of the version it loaded.
     */
    const attempt = <A, E>(
      path: string,
      run: (read: Set<string>, startedAt: number) => Effect.Effect<A, E>,
      onFailure: (snapshot: Snapshot) => void
    ): Effect.Effect<A, E> =>
      Effect.gen(function* () {
        const startedAt = yield* Clock.currentTimeMillis;
        const read = new Set<string>();
        const root = Option.getOrElse(yield* files.realPath(path), () => path);
        read.add(join(root, "package.json"));
        return yield* run(read, startedAt).pipe(
          Effect.tapError(() => Effect.map(snapshot(root, startedAt, read), onFailure))
        );
      });

    /** Loads and registers a new package. None when the package declares no back-end plugin. */
    const add = (path: string): Effect.Effect<Option.Option<PluginStatus>, InstallError> =>
      attempt(
        path,
        (read, startedAt) =>
          Effect.gen(function* () {
            const candidate = yield* readCandidate(path);
            if (Option.isNone(candidate)) return Option.none();
            const { id, root } = candidate.value;
            const registered = Option.isSome(yield* Effect.option(manager.status(id)));
            if (registered || installed.has(id)) return yield* new DuplicatePlugin({ id });
            const { definition, module } = yield* load(candidate.value, read);
            // Registered before it ever ran: nothing can still be stopping.
            const status = yield* manager.register(definition).pipe(Effect.tapError(() => module.release));
            const loaded = yield* snapshot(root, startedAt, read);
            installed.set(id, { package: { ...candidate.value, name: definition.name }, module, snapshot: loaded });
            attempts.delete(path);
            failures.delete(path);
            log.info("plugin installed", { plugin: id, path });
            return Option.some(status);
          }),
        failed => attempts.set(path, failed)
      );

    const install = (path: string): Effect.Effect<PluginStatus, InstallError> =>
      Effect.gen(function* () {
        const status = yield* add(path);
        if (Option.isNone(status)) {
          return yield* new InvalidManifest({ path, reason: "package.json declares no ntplatform.plugin" });
        }
        // Registered just before, under the loader's lock.
        return yield* Effect.orDie(manager.enable(status.value.id));
      });

    const upgrade = (id: string): Effect.Effect<PluginStatus, UpgradeError> =>
      Effect.gen(function* () {
        const current = installed.get(id);
        if (!current) return yield* new UnknownPlugin({ id });
        const { path } = current.package;
        return yield* attempt(
          path,
          (read, startedAt) =>
            Effect.gen(function* () {
              const found = yield* readCandidate(path);
              if (Option.isNone(found)) {
                return yield* new InvalidManifest({ path, reason: "package.json declares no ntplatform.plugin" });
              }
              const candidate = found.value;
              if (candidate.id !== id) {
                return yield* new InvalidManifest({
                  path,
                  reason: `package.json now declares plugin "${candidate.id}" instead of "${id}"`,
                });
              }
              const loaded = yield* load(candidate, read);
              const previous = yield* Effect.option(manager.status(id));
              // Validated before anything stops; on any failure the previous version keeps running.
              yield* manager.replace(id, loaded.definition).pipe(
                Effect.tapError(error => {
                  if (!(error instanceof ReplaceFailed) || error.restored) return loaded.module.release;
                  // The manager holds the previous definition again, so its modules stay loaded,
                  // and the new version may still be stopping. The reason is the plugin's own
                  // error: it goes to `failures`, not to the log.
                  log.error("plugin upgrade failed and the previous version did not restart", { plugin: id, path });
                  return retire(loaded.module);
                })
              );
              installed.set(id, {
                package: { ...candidate, name: loaded.definition.name },
                module: loaded.module,
                snapshot: yield* snapshot(candidate.root, startedAt, read),
              });
              // The previous version's release may outlive the manager's timeout.
              yield* retire(current.module);
              failures.delete(path);
              // `replace` restarts only a running plugin; a failed one gets another chance.
              if (Option.isSome(previous) && previous.value.state === "failed") {
                yield* Effect.ignore(manager.enable(id));
              }
              log.info("plugin upgraded", { plugin: id, path });
              return yield* Effect.orDie(manager.status(id));
            }),
          failed => {
            const entry = installed.get(id);
            if (entry) installed.set(id, { ...entry, retry: failed });
          }
        );
      });

    const uninstall = (id: string): Effect.Effect<void, UnknownPlugin> =>
      Effect.gen(function* () {
        const current = installed.get(id);
        if (!current) return yield* new UnknownPlugin({ id });
        yield* Effect.ignore(manager.unregister(id));
        installed.delete(id);
        yield* retire(current.module);
        log.info("plugin uninstalled", { plugin: id, path: current.package.path });
      });

    /**
     * Package directories of the plugins directory, `@scope/name` ones included. Files at its root
     * (`README.md`) are not packages; a scope that cannot be read is reported apart.
     */
    const listDirectory = (
      directory: string
    ): Effect.Effect<{ readonly paths: string[]; readonly problems: LoadFailure[] }, FileSystemError> =>
      Effect.gen(function* () {
        const paths: string[] = [];
        const problems: LoadFailure[] = [];
        for (const name of yield* files.readDirectory(directory)) {
          const path = join(directory, name);
          if (name.startsWith(".") || name === "node_modules" || !(yield* files.isDirectory(path))) continue;
          if (!name.startsWith("@")) {
            paths.push(path);
            continue;
          }
          const scoped = yield* Effect.result(files.readDirectory(path));
          if (Result.isFailure(scoped)) {
            problems.push({ path, error: scoped.failure });
            continue;
          }
          for (const entry of scoped.success) {
            const scopedPath = join(path, entry);
            if (!entry.startsWith(".") && (yield* files.isDirectory(scopedPath))) paths.push(scopedPath);
          }
        }
        return { paths, problems };
      });

    const listDependencies = (
      hostPackage: string
    ): Effect.Effect<
      { readonly paths: string[]; readonly problems: LoadFailure[] },
      FileSystemError | InvalidManifest
    > =>
      Effect.gen(function* () {
        const json = yield* files.readJson(hostPackage);
        const manifest = yield* Schema.decodeUnknownEffect(HostManifest)(json).pipe(
          Effect.mapError(error => new InvalidManifest({ path: hostPackage, reason: error.message }))
        );
        const from = resolve(hostPackage, "..");
        const paths = yield* Effect.forEach(Object.keys(manifest.dependencies ?? {}), name =>
          files.resolvePackage(name, from).pipe(
            // An unresolved dependency is reported at the path a flat install would use.
            Effect.map(Option.getOrElse(() => join(from, "node_modules", name)))
          )
        );
        return { paths, problems: [] };
      });

    const isInstalledAt = (path: string, root: Option.Option<string>) =>
      [...installed.values()].some(
        ({ package: plugin }) => plugin.path === path || (Option.isSome(root) && plugin.root === root.value)
      );

    const discover = Effect.gen(function* () {
      const failed: LoadFailure[] = [];
      const statuses: PluginStatus[] = [];
      const sources: {
        readonly path: string;
        readonly list: Effect.Effect<
          { readonly paths: string[]; readonly problems: LoadFailure[] },
          LoadFailure["error"]
        >;
      }[] = [];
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
        const listed = yield* Effect.result(source.list);
        if (Result.isFailure(listed)) {
          failed.push({ path: source.path, error: listed.failure });
          continue;
        }
        failed.push(...listed.success.problems);
        for (const path of listed.success.paths) {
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

    /** Whether the package directory now leads somewhere else (replaced, or a link switched). */
    const moved = (path: string, root: string, changed: readonly string[]): Effect.Effect<boolean> =>
      changed.includes(path)
        ? files.realPath(path).pipe(Effect.map(now => Option.isNone(now) || now.value !== root))
        : Effect.succeed(false);

    /** Whether changes below a package altered what its installed version runs. */
    const changedCode = (entry: Installed, changed: readonly string[]): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const { path, root } = entry.package;
        if (yield* moved(path, root, changed)) return true;
        // Read when it is compared: modules the plugin imported since it loaded count too.
        const loaded = new Set(yield* entry.module.files);
        for (const file of changedFiles(path, root, changed)) {
          const recorded = entry.snapshot.read.get(file);
          if (recorded === undefined) {
            // A module imported after the load: its change is one the running code may use.
            if (loaded.has(file)) return true;
            continue;
          }
          if ((yield* digestOf(file)) !== recorded) return true;
        }
        return false;
      });

    /**
     * Whether a failed attempt is worth another one: a file it read changed, the package moved, or
     * a file appeared that may be the one it was missing. A file the package itself rewrites
     * (a log, a cache) is in `existing` already, so it does not retry.
     */
    const worthRetrying = (failed: Snapshot, path: string, changed: readonly string[]): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        if (yield* moved(path, failed.root, changed)) return true;
        for (const file of changedFiles(path, failed.root, changed)) {
          const recorded = failed.read.get(file);
          if (recorded !== undefined) {
            if ((yield* digestOf(file)) !== recorded) return true;
          } else if (!failed.existing.has(file) && (yield* files.isFile(file))) {
            return true;
          }
        }
        return false;
      });

    /** Reports a failure, unless the same one is already reported for this path. */
    const reportOnce = (failure: LoadFailure) => {
      if (failures.get(failure.path)?.error.name !== failure.error.name) report(failure);
    };

    /** Applies a batch of changes of the plugins directory. */
    const reconcile = (directory: string, changes: readonly string[]): Effect.Effect<void> =>
      Effect.gen(function* () {
        const exists = yield* files.isDirectory(directory);
        const listed = exists
          ? yield* Effect.result(listDirectory(directory))
          : Result.succeed<{ readonly paths: string[]; readonly problems: LoadFailure[] }>({ paths: [], problems: [] });
        if (Result.isFailure(listed)) return reportOnce({ path: directory, error: listed.failure });
        listed.success.problems.forEach(reportOnce);
        const present = new Set(listed.success.paths);
        const rescan = changes.includes("");
        const absolute = [...new Set(changes)].map(change => join(directory, change));
        const inSlot = (path: string) => {
          const slot = isWithin(path, directory) ? slotOf(relative(directory, path)) : undefined;
          return slot !== undefined && join(directory, slot) === path;
        };
        // Forget the failures of packages that are gone.
        for (const path of new Set([...failures.keys(), ...attempts.keys()])) {
          if (inSlot(path) && !present.has(path) && !isInstalledAt(path, Option.none())) {
            failures.delete(path);
            attempts.delete(path);
          }
        }
        // Only the packages that sit in a slot of the directory: one installed from a nested path
        // is not the watcher's to remove.
        for (const entry of [...installed.values()].filter(({ package: { path } }) => inSlot(path))) {
          const { id, path } = entry.package;
          if (present.has(path)) {
            const retry = entry.retry !== undefined && (yield* worthRetrying(entry.retry, path, absolute));
            if (!retry && !(yield* changedCode(entry, absolute))) continue;
            const candidate = yield* Effect.result(readCandidate(path));
            const replaced = Result.isSuccess(candidate) && Option.getOrUndefined(candidate.success)?.id !== id;
            if (!replaced) {
              // An invalid manifest fails the upgrade and keeps the running version.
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
          const failed = attempts.get(path);
          if (failed !== undefined && !rescan && !(yield* worthRetrying(failed, path, absolute))) continue;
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
      const listener = {
        onChange: (path: string) => {
          // Changes in `node_modules` and hidden directories (caches, VCS metadata) are not
          // watched; the files a plugin loads from its dependencies are not compared either.
          if (path.split(sep).some(segment => segment === "node_modules" || segment.startsWith("."))) return;
          Queue.offerUnsafe(changes, path);
        },
        onClose: (error?: FileSystemError) => {
          log.error("plugin watcher stopped", { directory, ...(error ? { error: errorName(error.cause) } : {}) });
          // Whatever happened to the directory, the next batch compares it with what runs.
          Queue.offerUnsafe(changes, "");
        },
      };

      /** The system watch on the directory as it is now, and what identifies that directory. */
      let armed: { readonly scope: Scope.Closeable; readonly identity: string } | undefined;
      const arm = (identity: string) =>
        Effect.gen(function* () {
          const scope = yield* Scope.make();
          yield* files.watch(directory, listener).pipe(
            Scope.provide(scope),
            Effect.tapError(() => Scope.close(scope, Exit.void))
          );
          armed = { scope, identity };
        });
      const disarm = Effect.suspend(() => {
        const current = armed;
        armed = undefined;
        return current ? Scope.close(current.scope, Exit.void) : Effect.void;
      });
      yield* Effect.addFinalizer(() => disarm);

      const identity = yield* files.identity(directory);
      if (Option.isNone(identity)) return yield* new FileSystemError({ path: directory, cause: "missing" });
      yield* arm(identity.value);

      /**
       * A system watch follows the directory it was set on: renamed away or removed, it reports
       * nothing more. Watch the directory that is at the path now, and compare it with what runs.
       */
      const follow = Effect.gen(function* () {
        const now = yield* files.identity(directory);
        const current = armed?.identity;
        if (Option.isSome(now) && now.value === current) return;
        if (current !== undefined) {
          yield* disarm;
          log.error("plugin watcher stopped", {
            directory,
            reason: Option.isNone(now) ? "the directory was removed" : "the directory was replaced",
          });
          Queue.offerUnsafe(changes, "");
        }
        if (Option.isNone(now)) return;
        const armedAgain = yield* Effect.result(arm(now.value));
        if (Result.isSuccess(armedAgain)) {
          log.info("plugin watcher armed again", { directory });
          Queue.offerUnsafe(changes, "");
        }
      });
      yield* Effect.forkScoped(Effect.repeat(follow, Schedule.spaced(recheck)));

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
        serialized(install(resolve(path))).pipe(
          Effect.tapError(error =>
            Effect.sync(() => {
              // Already installed from this path (the watcher came first): not a failure of it.
              const twice = error instanceof DuplicatePlugin && installed.get(error.id)?.package.path === resolve(path);
              if (!twice) report({ path: resolve(path), error });
            })
          )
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

function millis(input: Duration.Input | undefined, fallback: Duration.Input): number {
  return Duration.toMillis(Duration.fromInputUnsafe(input ?? fallback));
}

/** Whether a path below a package is in its `node_modules` or a hidden directory. */
function ignored(path: string, root: string): boolean {
  return relative(root, path)
    .split(sep)
    .some(segment => segment === "node_modules" || segment.startsWith("."));
}

/** The changed files below a package, as real paths below its root. */
function changedFiles(path: string, root: string, changed: readonly string[]): string[] {
  return changed.filter(file => file !== path && isWithin(file, path)).map(file => join(root, relative(path, file)));
}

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
