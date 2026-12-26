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
 * - an installed package is reloaded when a file it loaded changes contents (its `package.json`
 *   included), or when its directory is replaced (a link switched, a directory renamed onto it).
 *   Touching its `package.json` (a change of its times alone) does not reload it, whether it runs
 *   or failed to start: its own code may be what wrote it back with the same contents, and would
 *   do so again at each reload. After a change of code it does not watch (outside the package,
 *   in its `node_modules`), reload it with `upgrade`: from the host's code, or through the API
 *   host's `POST /api/v1/plugins/:id/reload`. The manager's `enable` starts the code already
 *   loaded again: it is enough after a fix of a data file its `enable` reads with `fs`, or once
 *   a cause outside the host passed, not after a change of code;
 * - a package that failed to load, or whose upgrade failed, is retried when one of its loadable
 *   files (`.ts`, `.js`, `.json`...) changes contents or appears, which may be the one it was
 *   missing; a file written during a failed attempt that the import did not read is the package's
 *   own output (a crash log), and rewriting it retries nothing. A package that failed to load runs
 *   no code once the version it replaced is released (`releaseDelay`), so touching its
 *   `package.json` then retries it too, unless the attempt itself wrote it back with the same
 *   contents, which retries nothing. While the previous version runs (a
 *   failed upgrade), only code and the files the attempt read count: the data that version keeps
 *   writing retries nothing, and other code waits the growing delay;
 * - a file that changed while a version loaded makes that version stale: it is recorded as it
 *   was before the load, so the change reloads the package. A file written during the load with
 *   the contents it had before counts too, by its times: the import may have read something else
 *   in between (a double save, a restored file). Rewritten so in two loads in a row, it is taken
 *   for the plugin's own doing and no longer counts, so a plugin that regenerates a file it
 *   imports at load time reloads once, not forever. Limits of the times: for a plugin that
 *   regenerates a file at each import, any such change of that file goes unseen, until its
 *   contents change; on a filesystem whose times are coarse (FAT keeps 2 seconds, some network
 *   mounts more), a change and its undoing within that resolution go unseen; a change of the
 *   status time alone during the load (`chmod`, `chown`, `ln`, `touch`) reloads once for nothing;
 * - a plugin that failed to start (its `enable` failed, for a reason the manager does not retry)
 *   is upgraded when a loadable file of its package changes contents or appears, even one it
 *   never loaded (a lazy `import()` that failed): a plugin disabled by hand is not. Only code
 *   files and files the version imported count: data that its code keeps writing once it failed
 *   (a timer, a detached fiber) retries nothing, and neither does a fix of a data file that its
 *   `enable` reads with `fs` (run `upgrade`, or the manager's `enable`). What its
 *   `enable` wrote before failing (a crash log) is compared with the package as the loader saw
 *   it once the start failed, so it retries nothing; a start the loader did not run (the host's
 *   `enableAll`, `retryFailedPlugins`, an admin's `enable`, the manager starting a `waiting`
 *   plugin once its provider comes) is not seen, so such a file retries it once more. An edit of a file the version read retries it after the first `retryDelay`;
 *   other code that changes or appears (a module it imports lazily, code it generates) waits the
 *   growing delay, so a version whose code keeps writing a code file once it failed is retried at
 *   that pace, at most once a minute;
 * - every automatic retry, and every reload of a stale version, waits a delay that grows with the
 *   failures in a row (`retryDelay`), but an edit of a file that a version that failed to start
 *   read waits only the first delay, counted from the last failure. A file that a failed attempt
 *   read and that changed while it ran, or that changed while the loader started a version, may
 *   be the plugin's own doing (a stamp its import or its `enable` writes): its retry, or the
 *   reload, waits the growing delay too, unless the file changes again;
 * - a package uninstalled with `uninstall` stays uninstalled until its `package.json` changes or
 *   is touched (once the version it stopped is released, after `releaseDelay`: until then that
 *   version's code may be what touched it), or until it is installed again;
 * - files outside the package directory (`plugins/_shared/util.ts`) and in its `node_modules`
 *   are not watched: upgrade the package explicitly after changing them (or touch its
 *   `package.json`, for a package that failed to load);
 * - a package whose directory is a symbolic link to a directory outside the plugins directory is
 *   not watched inside: the link itself is, so switching it reloads the package, but changing its
 *   files does not;
 * - Bun caches path resolution for the process: a file renamed (`greeting.ts` to `greeting.js`)
 *   or a symbolic link repointed inside a package is not seen by the next load, which fails until
 *   the host restarts (the loader logs it);
 * - a plugin that rewrites a file it imports (or its `package.json`) with new contents is reloaded
 *   each time it does: after the growing delay when its import or its `enable` writes it, at once
 *   when its code writes it later (a timer);
 * - operations run one at a time: while an upgrade migrates its database, the changes that come
 *   are applied in the next batch, once it is done.
 *
 * Never call the loader from a plugin's `enable` or finalizers: the operation would wait on the
 * one that is running it, as for the manager.
 *
 * @module
 */
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { isPluginId, type Logger, type PluginDefinition } from "@neotamia/ntplatform-sdk";
import { declaresPlugin, decodePluginPackage } from "@neotamia/ntplatform-sdk/manifest";
import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Exit,
  Fiber,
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
  type PluginFailure,
  PluginManager,
  type PluginStatus,
  ReplaceFailed,
  RETRYABLE,
  type ServiceConflict,
  UnknownPlugin,
} from "../manager";
import { errorType, withoutErrors } from "../error-type";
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
  /**
   * Defaults to JSON lines on the console, where an `Error` among the fields is written as
   * `{ errorType }` (see `withoutErrors`). A logger given here gets the fields as they are: pass
   * them through `withoutErrors` before writing them.
   */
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
  /**
   * First delay before retrying what may succeed later: an upgrade that another host's migrations
   * held back (`locked`, `pending`), retried 5 times; a failed package that keeps getting new
   * files. It doubles each time, up to 1 minute. Defaults to 2 seconds.
   */
  readonly retryDelay?: Duration.Input;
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

/** A failure as `failures` keeps it. */
export interface RecordedLoadFailure extends LoadFailure {
  /**
   * When the package started failing this way: a retry that fails with the same error and message
   * keeps it (for a failed upgrade, the same outcome: its reason is the plugin's own text). The
   * loader keeps it in memory only, so a restart dates the failure again.
   */
  readonly since: Date;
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
  readonly failures: Effect.Effect<readonly RecordedLoadFailure[]>;
  /**
   * Watches the plugins directory until the scope closes: a new package is installed, a package
   * whose loaded files changed is upgraded, a removed one uninstalled. Does nothing without a
   * `directory`. A directory that does not exist yet is logged and watched for: its packages are
   * installed once it appears. Fails only when the system watch cannot be set.
   */
  readonly watch: Effect.Effect<void, FileSystemError, Scope.Scope>;
}

export class PluginLoader extends Context.Service<PluginLoader, PluginLoaderShape>()("ntplatform/PluginLoader") {
  static layer(
    options: PluginLoaderOptions
  ): Layer.Layer<PluginLoader, never, PluginManager | PluginFiles | ModuleImporter> {
    // Released with the layer: the loader's plugins are unregistered and their modules disposed.
    return Layer.effect(PluginLoader, makePluginLoader(options));
  }
}

/** A file that could not be read. */
const MISSING = "";
/**
 * Recorded for a file written during a load with the contents it had before: the import may have
 * read something else, so any change of it reloads the version, whatever its contents.
 */
const REWRITTEN = "\0rewritten";
/** Files a plugin may import: a new one may be the module a failed load was missing. */
const LOADABLE = /\.(?:[cm]?[jt]sx?|json5?|jsonc|toml|ya?ml|txt|html|wasm|node)$/u;
/** Code files: what a plugin is made of, not the data it may write next to it. */
const CODE = /\.(?:[cm]?[jt]sx?|wasm|node)$/u;
/** Retries of an upgrade that another host's migrations held back. */
const MIGRATION_RETRIES = 5;
const MAX_RETRY_DELAY = 60_000;

/** The package's loadable files before a load: their digests, and their times. */
interface Fingerprints {
  readonly digests: ReadonlyMap<string, string>;
  readonly times: ReadonlyMap<string, string>;
}

/** What a load, or an attempt to load, read from a package. */
interface Snapshot {
  /** Real path of the package directory. */
  readonly root: string;
  /** What identifies that directory (device, inode, creation), to see it replaced. */
  readonly identity: Option.Option<string>;
  /**
   * Digest of each file it depends on (real paths, `package.json` included), as it was before the
   * load read it: the files a load read, or every loadable file of the package for an attempt that
   * failed, since its error may be in any.
   */
  readonly read: ReadonlyMap<string, string>;
  /** The package's files once it was read: a loadable file that appears later may be one it was missing. */
  readonly existing: ReadonlySet<string>;
  /**
   * Every loadable file of the package as it was before the load: what a module imported later
   * (an `import()` in `enable`) is compared with.
   */
  readonly before: ReadonlyMap<string, string>;
  /** For an attempt that failed: the files it read itself, its `package.json` included. */
  readonly imported?: ReadonlySet<string>;
  /**
   * For an attempt that failed: the files it read whose contents changed while it ran, as it left
   * them. The change may be its own doing (a stamp it writes before throwing): it retries with the
   * growing delay, unless they change again.
   */
  readonly during?: ReadonlyMap<string, string>;
}

interface Installed {
  readonly package: InstalledPackage;
  readonly module: LoadedModule;
  readonly snapshot: Snapshot;
  /** What the last failed upgrade read: set until an upgrade succeeds. */
  readonly retry?: Snapshot;
  /** Loaded files that changed during the load: its reload waits the retry delay. */
  readonly stale?: true;
  /** Loaded files written during the load with the contents they had before it. */
  readonly rewritten?: ReadonlySet<string>;
  /**
   * The package as it was right after the loader saw this version fail to start: a file its
   * `enable` wrote before failing (a crash log, a last error) is its own output, not a fix.
   */
  readonly failedStart?: Baseline;
  /**
   * Files this version depends on whose contents changed while the loader started it, as its
   * start left them: likely its own doing (a stamp its `enable` writes), so a reload for them waits
   * the growing delay, unless they change again.
   */
  readonly startWrites?: ReadonlyMap<string, string>;
}

/** The package's files, and the digests of its loadable ones, at one point in time. */
interface Baseline {
  readonly digests: ReadonlyMap<string, string>;
  readonly existing: ReadonlySet<string>;
  /**
   * The failure it was taken after, as the manager holds it: each failure is a new object, so
   * another start since (an admin's, the host's), whether it worked or not, makes it stale.
   */
  readonly failure: PluginFailure;
}

/** What the manifest tells about a package, before any of its code runs. */
type Candidate = Omit<InstalledPackage, "name">;

const HostManifest = Schema.Struct({
  dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

export const makePluginLoader = (
  options: PluginLoaderOptions
): Effect.Effect<PluginLoaderShape, never, PluginManager | PluginFiles | ModuleImporter | Scope.Scope> =>
  Effect.gen(function* () {
    const manager = yield* PluginManager;
    const files = yield* PluginFiles;
    const modules = yield* ModuleImporter;
    const log = options.logger ?? consoleLogger;
    const installed = new Map<string, Installed>();
    const failures = new Map<string, RecordedLoadFailure>();
    /** What the last failed attempt read, for each package path that is not installed. */
    const attempts = new Map<string, Snapshot>();
    /** Failed attempts in a row, and when the last one ended, for each package path. */
    const backoff = new Map<string, { readonly count: number; readonly at: number }>();
    /** Packages uninstalled on request, with the `package.json` they had: the watcher leaves them. */
    const held = new Map<string, string>();
    /** Modules of versions that stopped, released after `releaseDelay`. */
    const retiring = new Map<LoadedModule, { readonly fiber: Fiber.Fiber<void>; readonly path: string }>();
    /**
     * Plugins whose upgrades keep failing to start, said once: the failure the last one left, by
     * plugin id. Another failure before the next upgrade means the plugin was started meanwhile.
     */
    const failingToStart = new Map<string, PluginFailure>();
    /** Retries of upgrades held back by migrations, by plugin id. */
    const retries = new Map<string, Fiber.Fiber<void>>();
    /** Set once the loader's scope closed: no operation runs any more. */
    let closed = false;
    /** Hands changes to the watcher, while one runs: a stale version reloads through it. */
    let offer: ((absolute: readonly string[]) => void) | undefined;
    /** Stale files found while no watcher runs: handed to the next one when it starts. */
    const pendingStale: string[] = [];
    const lock = yield* Semaphore.make(1);
    // Like the manager's operations: an interrupted caller must not leave a plugin half swapped.
    const serialized = <A, E>(operation: Effect.Effect<A, E>) =>
      lock.withPermits(1)(
        Effect.uninterruptible(
          Effect.suspend(() => (closed ? Effect.die(new Error("The plugin loader is closed")) : operation))
        )
      );
    const loadTimeout = millis(options.loadTimeout, "30 seconds");
    const releaseDelay = millis(options.releaseDelay, "1 minute");
    const retryDelay = millis(options.retryDelay, "2 seconds");
    const debounce = millis(options.watchDebounce, "200 millis");
    const maxWait = millis(options.watchMaxWait, "2 seconds");
    const recheck = millis(options.watchRecheck, "1 second");
    const allowedIds = new Set(options.allow.ids ?? []);
    // Real paths, so that a symbolic link cannot move a package into an allowed directory.
    const allowedRoots = yield* Effect.forEach(options.allow.paths ?? [], path =>
      files.realPath(resolve(path)).pipe(Effect.map(Option.getOrElse(() => resolve(path))))
    );

    /**
     * Records a failure and logs it, unless `quiet` and the same kind of failure is already
     * recorded for this path (a retry that fails again). The log carries the error's message, which
     * is the loader's or the manager's own text (a `ReplaceFailed`'s reason is the manager's
     * failure message, never what the new version threw). Of what the plugin's code threw, only
     * its type is logged (see `errorType`): an import's cause may carry anything, so it is kept in
     * `failures` for the caller to decide. The date comes from the `Clock`, as the backoff's does.
     */
    const report = (failure: LoadFailure, { quiet = false } = {}): Effect.Effect<void> =>
      Effect.map(Clock.currentTimeMillis, now => {
        const { path, error } = failure;
        const previous = failures.get(path);
        // The same kind of failure is not logged again; one that reads otherwise is a new date.
        const repeated = previous?.error.name === error.name;
        const same = repeated && signature(previous.error) === signature(error);
        failures.set(path, { ...failure, since: same ? previous.since : new Date(now) });
        if (quiet && repeated) return;
        log.warn("plugin not loaded", {
          path,
          error: error.name,
          reason: error.message,
          ...(error instanceof ImportFailed ? { cause: errorType(error.cause) } : {}),
          ...(error instanceof ReplaceFailed && error.errorType !== undefined ? { errorType: error.errorType } : {}),
        });
      });

    /** Withdraws the subjects the plugin at `path` claimed when it was refused for them. */
    const withdrawClaimsAt = (path: string): Effect.Effect<void> => {
      const error = failures.get(path)?.error;
      // Bracket access: `bun lint` flags `._tag` even though the configuration allows `_tag`.
      return error?.["_tag"] === "InvalidPlugin" ? manager.withdrawClaims(error.id) : Effect.void;
    };

    /** Forgets what `path` failed with: it loaded, or no longer declares a back-end plugin. */
    const forget = (path: string) => {
      failures.delete(path);
      attempts.delete(path);
      backoff.delete(path);
    };

    /**
     * After a listing of `source` that worked: forgets the failure of the source itself, and those
     * of its `@scope` directories that this listing read. A scope has no package of its own, so
     * nothing else would ever clear them.
     */
    const forgetListed = (source: string, problems: readonly LoadFailure[]) => {
      const failing = new Set(problems.map(problem => problem.path));
      for (const path of failures.keys()) {
        const scope = dirname(path) === source && basename(path).startsWith("@");
        if ((path === source || scope) && !failing.has(path)) failures.delete(path);
      }
    };

    /**
     * Released once a release that outlived the manager's timeout had time to finish. Its code may
     * run until then (a timer of its top level): `path` is the package it came from.
     */
    const retire = (module: LoadedModule, path: string): Effect.Effect<void> =>
      Effect.gen(function* () {
        const fiber = yield* Effect.forkDetach(
          Effect.andThen(
            Effect.sleep(releaseDelay),
            Effect.andThen(
              module.release,
              Effect.sync(() => {
                retiring.delete(module);
              })
            )
          )
        );
        retiring.set(module, { fiber, path });
      });

    /** Whether code of a stopped version of the package at `path` may still run. */
    const retiringAt = (path: string): boolean => [...retiring.values()].some(each => each.path === path);

    /**
     * The digest a snapshot records for `file` (that of `package.json` carries its modification
     * time, since `touch package.json` retries a package that failed to load: see `matches`), and
     * its times, which tell a file written again with the same contents.
     */
    const fingerprintNow = (file: string, root: string): Effect.Effect<{ digest: string; time: string }> =>
      Effect.map(files.fingerprint(file), found => {
        if (Option.isNone(found)) return { digest: MISSING, time: MISSING };
        const { digest, modifiedAt, changedAt } = found.value;
        return {
          digest: file === join(root, "package.json") ? `${digest}@${modifiedAt}` : digest,
          time: `${modifiedAt}:${changedAt}`,
        };
      });

    const digestNow = (file: string, root: string): Effect.Effect<string> =>
      Effect.map(fingerprintNow(file, root), ({ digest }) => digest);

    /** The loadable files of the package. */
    const loadableFiles = (root: string): Effect.Effect<string[]> =>
      Effect.map(files.listFiles(root), all =>
        own(
          root,
          all.filter(file => LOADABLE.test(file))
        )
      );

    /** The loadable files of the package and its `package.json`, fingerprinted before a load reads them. */
    const fingerprintPackage = (root: string): Effect.Effect<Fingerprints> =>
      Effect.gen(function* () {
        const loadable = [join(root, "package.json"), ...(yield* loadableFiles(root))];
        const digests = new Map<string, string>();
        const times = new Map<string, string>();
        for (const file of loadable) {
          const { digest, time } = yield* fingerprintNow(file, root);
          digests.set(file, digest);
          times.set(file, time);
        }
        return { digests, times };
      });

    /**
     * What a load that succeeded depends on: the files it read, as they were before it read them.
     * Fingerprinted again right after the import, a file that changed in between means the code
     * that runs is not what is on disk now: the version is `stale`, and its recorded "before"
     * makes the change reload it.
     *
     * A file written in between with the contents it had before is stale too (by its times): the
     * import may have read what it held for a moment. Nothing tells that apart from a plugin that
     * rewrites, as it loads, a file it imports, with the same contents. So a file `rewritten` by
     * the previous load as well is taken for the plugin's doing: it reloads once, not forever.
     * For a plugin that does so at each load, a change of that file during a load is then never
     * seen by its times, only by its contents. A change and its undoing within the resolution of
     * the filesystem's times are not seen either, and a status change alone (`chmod`, `touch`)
     * reloads once for nothing. Its `package.json` goes the same way: by its contents, then its
     * times, although its digest carries its modification time.
     */
    const loadedSnapshot = (
      root: string,
      before: Fingerprints,
      read: Iterable<string>,
      previouslyRewritten: ReadonlySet<string> = new Set()
    ): Effect.Effect<{
      readonly snapshot: Snapshot;
      readonly stale: readonly string[];
      readonly rewritten: ReadonlySet<string>;
    }> =>
      Effect.gen(function* () {
        const stale: string[] = [];
        const rewritten = new Set<string>();
        const recorded = new Map<string, string>();
        for (const file of own(root, [join(root, "package.json"), ...read])) {
          const now = yield* fingerprintNow(file, root);
          const earlier = before.digests.get(file);
          if (earlier === undefined) {
            recorded.set(file, now.digest);
          } else if (contentsOf(earlier) !== contentsOf(now.digest)) {
            stale.push(file);
            recorded.set(file, earlier);
          } else if (before.times.get(file) !== now.time) {
            rewritten.add(file);
            const byThePlugin = previouslyRewritten.has(file);
            if (!byThePlugin) stale.push(file);
            recorded.set(file, byThePlugin ? earlier : REWRITTEN);
          } else {
            recorded.set(file, earlier);
          }
        }
        const snapshot: Snapshot = {
          root,
          identity: yield* files.identity(root),
          read: recorded,
          existing: new Set(yield* files.listFiles(root)),
          before: before.digests,
        };
        return { snapshot, stale, rewritten };
      });

    /**
     * What a failed attempt depends on: every loadable file of the package (its error may be in
     * any), as it was before the attempt for the files it read. A file the attempt did not read is
     * recorded as it is now, whether the attempt created it or rewrote it: a crash log or a last
     * error it wrote does not retry it, unless it changes again. Its `package.json` counts as read.
     * A file it read whose contents changed meanwhile is recorded as before, and `during` keeps how
     * the attempt left it. A `package.json` written back with the same contents meanwhile counts as
     * the attempt's own doing, so a person's `touch package.json` during a slow import that then
     * fails retries nothing: touch it again once the failure is logged.
     */
    const failedSnapshot = (root: string, before: Fingerprints, read: Iterable<string>): Effect.Effect<Snapshot> =>
      Effect.gen(function* () {
        const all = yield* files.listFiles(root);
        const readByIt = new Set([join(root, "package.json"), ...read]);
        const recorded = new Map<string, string>();
        const during = new Map<string, string>();
        for (const file of own(root, [
          ...before.digests.keys(),
          ...all.filter(entry => LOADABLE.test(entry)),
          ...read,
        ])) {
          const earlier = before.digests.get(file);
          const now = yield* digestNow(file, root);
          // Its `package.json` written back with the same contents is the attempt's own doing.
          const kept = earlier !== undefined && readByIt.has(file) && !matches(now, earlier);
          recorded.set(file, kept ? earlier : now);
          if (kept) during.set(file, now);
        }
        return {
          root,
          identity: yield* files.identity(root),
          read: recorded,
          existing: new Set(all),
          before: before.digests,
          imported: new Set(own(root, readByIt)),
          ...(during.size > 0 ? { during } : {}),
        };
      });

    /** Failures (or stale loads) in a row for a package path: the next automatic retry waits longer. */
    const backOff = (path: string): Effect.Effect<void> =>
      Effect.map(Clock.currentTimeMillis, now => {
        backoff.set(path, { count: (backoff.get(path)?.count ?? 0) + 1, at: now });
      });

    /**
     * How long the next automatic retry of `path` must still wait: the delay that grows with the
     * failures in a row, or only the first delay (`growing: false`, for someone's edit).
     */
    const waitFor = (path: string, growing: boolean): Effect.Effect<number> =>
      Effect.map(Clock.currentTimeMillis, now => {
        const last = backoff.get(path);
        if (last === undefined) return 0;
        return last.at + (growing ? Math.min(retryDelay * 2 ** (last.count - 1), MAX_RETRY_DELAY) : retryDelay) - now;
      });

    /**
     * A version that loaded files that changed meanwhile: reload it, through the watcher, after the
     * delay. The caller resets the delay of a version that is not stale, once it knows it started.
     */
    const reloadStale = (id: string, path: string, root: string, stale: readonly string[]): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (stale.length === 0) return;
        yield* backOff(path);
        log.info("plugin files changed while they loaded", { plugin: id, path });
        const changed = stale.map(file => join(path, relative(root, file)));
        if (offer) offer(changed);
        else pendingStale.push(...changed);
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
            log.error("plugin module error", { plugin: candidate.id, error: errorType(error) })
          )
          .pipe(
            Effect.timeoutOrElse({
              duration: loadTimeout,
              orElse: () =>
                Effect.fail(
                  new ImportFailed({ path: candidate.module, cause: new ImportTimeout({ milliseconds: loadTimeout }) })
                ),
            }),
            Effect.tapError(error =>
              Effect.sync(() => {
                error.files?.forEach(file => read.add(file));
                if (error.missing !== undefined) {
                  log.error(
                    "plugin import looks for a file that no longer exists; restart the host to pick up renamed files",
                    {
                      plugin: candidate.id,
                      file: error.missing,
                    }
                  );
                }
              })
            ),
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
            // The exported id is any string the module chose: quoted only when it is a plugin id.
            ({ id }) =>
              invalid(
                `it exports ${isPluginId(id) ? `plugin "${id}"` : "another plugin"}, package.json declares "${candidate.id}"`
              )
          ),
          Effect.tapError(() => module.release)
        );
        return { definition, module };
      });

    /**
     * Runs one attempt on the package at `path`, with the fingerprints of its loadable files taken
     * before it: on failure, `onFailure` gets what the attempt depended on, and the next automatic
     * retry waits longer.
     */
    const attempt = <A, E>(
      path: string,
      run: (read: Set<string>, before: Fingerprints) => Effect.Effect<A, E>,
      onFailure: (snapshot: Snapshot) => void
    ): Effect.Effect<A, E> =>
      Effect.gen(function* () {
        const read = new Set<string>();
        const root = Option.getOrElse(yield* files.realPath(path), () => path);
        const before = yield* fingerprintPackage(root);
        return yield* run(read, before).pipe(
          Effect.tapError(() =>
            Effect.gen(function* () {
              onFailure(yield* failedSnapshot(root, before, read));
              yield* backOff(path);
            })
          )
        );
      });

    /** Loads and registers a new package. None when the package declares no back-end plugin. */
    const add = (path: string): Effect.Effect<Option.Option<PluginStatus>, InstallError> =>
      attempt(
        path,
        (read, before) =>
          Effect.gen(function* () {
            const candidate = yield* readCandidate(path);
            if (Option.isNone(candidate)) {
              // A dashboard-only package now, or no plugin at all: what it failed with is over.
              yield* withdrawClaimsAt(path);
              forget(path);
              return Option.none();
            }
            const { id, root } = candidate.value;
            const registered = Option.isSome(yield* Effect.option(manager.status(id)));
            if (registered || installed.has(id)) return yield* new DuplicatePlugin({ id });
            const { definition, module } = yield* load(candidate.value, read);
            // Right after the import, before the version starts: what it read is what it runs.
            const { snapshot, stale, rewritten } = yield* loadedSnapshot(root, before, read);
            // Registered before it ever ran: nothing can still be stopping.
            const status = yield* manager.register(definition).pipe(Effect.tapError(() => module.release));
            installed.set(id, {
              package: { ...candidate.value, name: definition.name },
              module,
              snapshot,
              ...(stale.length > 0 ? { stale: true as const } : {}),
              ...(rewritten.size > 0 ? { rewritten } : {}),
            });
            attempts.delete(path);
            failures.delete(path);
            held.delete(path);
            log.info("plugin installed", { plugin: id, path });
            if (stale.length === 0) backoff.delete(path);
            yield* reloadStale(id, path, root, stale);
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
        const enabled = yield* Effect.orDie(manager.enable(status.value.id));
        yield* noteStart(status.value.id);
        return enabled;
      });

    /**
     * Whether the plugin is `failed` for a reason the manager does not retry on its own (its
     * `enable` failed, timed out, broke its contract...; `RETRYABLE` ones are the manager's, and
     * the loader's own migration retries): only new code can start it. One disabled by hand is
     * `disabled`, not `failed`. The failure as the manager holds it, or none.
     */
    const startFailure = (id: string): Effect.Effect<PluginFailure | undefined> =>
      Effect.map(Effect.option(manager.status(id)), status => {
        if (Option.isNone(status) || status.value.state !== "failed") return undefined;
        const failure = status.value.failure;
        return failure !== undefined && !RETRYABLE.has(failure.reason) ? failure : undefined;
      });

    /**
     * After the loader started a version: whether it failed to start, and if so the package as it
     * is now, which `changedSinceStart` compares with. A version that started drops what an earlier
     * failure recorded, and keeps the files its start changed (`startWrites`), which make the next
     * automatic reload wait longer. Kept only if that version still runs: an upgrade may have
     * replaced it meanwhile (the watcher's `enable` runs outside the lock).
     */
    const noteStart = (id: string): Effect.Effect<"started" | "wrote" | "failed"> =>
      Effect.gen(function* () {
        const failure = yield* startFailure(id);
        const entry = installed.get(id);
        if (failure === undefined) {
          failingToStart.delete(id);
          if (!entry) return "started";
          // A stale version reloads anyway, after its own delay.
          const { root } = entry.package;
          const drift =
            entry.stale === true
              ? new Map<string, string>()
              : yield* driftOf(entry, own(root, [...entry.snapshot.read.keys(), ...(yield* entry.module.files)]));
          const now = installed.get(id);
          if (now?.module === entry.module) {
            const { failedStart: _, startWrites: __, ...started } = now;
            installed.set(id, drift.size > 0 ? { ...started, startWrites: drift } : started);
          }
          if (drift.size === 0) return "started";
          yield* backOff(entry.package.path);
          return "wrote";
        }
        if (!entry) return "failed";
        const { root } = entry.package;
        const all = yield* files.listFiles(root);
        const digests = new Map<string, string>();
        for (const file of own(
          root,
          all.filter(each => LOADABLE.test(each))
        )) {
          digests.set(file, yield* digestNow(file, root));
        }
        const now = installed.get(id);
        if (now?.module === entry.module) {
          installed.set(id, { ...now, failedStart: { digests, existing: new Set(all), failure } });
        }
        return "failed";
      });

    const cancelRetry = (id: string): Effect.Effect<void> =>
      Effect.suspend(() => {
        const fiber = retries.get(id);
        retries.delete(id);
        return fiber ? Fiber.interrupt(fiber) : Effect.void;
      });

    /**
     * Retries, with a growing delay, an upgrade that migrations held back: another host held the
     * plugin's migrations (`locked`), or they outlived the manager's wait (`pending`). When the new
     * version is in place, starting it is enough; otherwise the upgrade runs again.
     */
    const scheduleRetry = (id: string, current: "previous" | "new"): Effect.Effect<void> =>
      Effect.gen(function* () {
        yield* cancelRetry(id);
        const retry = Effect.gen(function* () {
          let target = current;
          const pathOf = () => installed.get(id)?.package.path;
          /** The plugin loaded: what said otherwise is stale. */
          const settled = () => {
            const entry = installed.get(id);
            if (!entry) return;
            failures.delete(entry.package.path);
            backoff.delete(entry.package.path);
            const { retry: _, ...rest } = entry;
            installed.set(id, rest);
          };
          for (let round = 1; round <= MIGRATION_RETRIES; round++) {
            const delay = Math.min(retryDelay * 2 ** (round - 1), MAX_RETRY_DELAY);
            yield* Effect.sleep(delay);
            if (closed || !installed.has(id)) return;
            if (target === "new") {
              // Only a plugin that still waits for those migrations: one disabled by hand stays so.
              const before = yield* Effect.option(manager.status(id));
              if (Option.isSome(before) && before.value.state === "enabled") return settled();
              const waiting =
                Option.isSome(before) && before.value.state === "failed" ? before.value.failure : undefined;
              if (waiting?.reason !== "locked" && waiting?.reason !== "pending") return;
              log.warn("plugin upgrade retried", { plugin: id, round });
              // Under the manager's lock, and only if nobody (a periodic `retryFailedPlugins`, an
              // admin) tried it again while this round waited: never twice in a row. Half the
              // delay, since a timer may fire a little early.
              const retried = yield* serialized(manager.retryFailed({ ids: [id], olderThan: delay / 2 }));
              const status = yield* Effect.option(manager.status(id));
              if (Option.isNone(status)) return;
              if (status.value.state === "enabled") return settled();
              if (retried.length === 0 && status.value.state !== "failed") return;
              const failure = status.value.state === "failed" ? status.value.failure : undefined;
              if (failure?.reason === "locked" || failure?.reason === "pending") continue;
              // It failed otherwise: `failures` says so, not the pending migrations any more.
              yield* noteStart(id);
              const path = pathOf();
              if (path !== undefined && failure !== undefined) {
                yield* report({
                  path,
                  error: new ReplaceFailed({
                    id,
                    reason: failure.message,
                    restored: false,
                    current: "new",
                    failure: failure.reason,
                    ...(failure.errorType === undefined ? {} : { errorType: failure.errorType }),
                  }),
                });
              }
              return;
            }
            log.warn("plugin upgrade retried", { plugin: id, round });
            const upgraded = yield* Effect.result(serialized(upgrade(id, { retrying: true })));
            if (Result.isSuccess(upgraded)) return settled();
            const error = upgraded.failure;
            if (!(error instanceof ReplaceFailed) || (error.failure !== "locked" && error.failure !== "pending")) {
              // Another failure than the migrations': report it as an explicit upgrade would.
              const path = pathOf();
              if (path !== undefined) yield* report({ path, error });
              return;
            }
            target = error.current;
          }
          log.error("plugin upgrade retries ran out", { plugin: id, retries: MIGRATION_RETRIES });
        }).pipe(Effect.ensuring(Effect.sync(() => retries.delete(id))));
        retries.set(id, yield* Effect.forkDetach(retry));
      });

    const upgrade = (id: string, { retrying = false } = {}): Effect.Effect<PluginStatus, UpgradeError> =>
      Effect.gen(function* () {
        const current = installed.get(id);
        if (!current) return yield* new UnknownPlugin({ id });
        if (!retrying) yield* cancelRetry(id);
        const { path } = current.package;
        return yield* attempt(
          path,
          (read, before) =>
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
              // Right after the import, before `replace` starts it: what it read is what it runs.
              const { snapshot, stale, rewritten } = yield* loadedSnapshot(
                candidate.root,
                before,
                read,
                current.rewritten
              );
              const previous = yield* Effect.option(manager.status(id));
              const swapped = Effect.gen(function* () {
                installed.set(id, {
                  package: { ...candidate, name: loaded.definition.name },
                  module: loaded.module,
                  snapshot,
                  ...(stale.length > 0 ? { stale: true as const } : {}),
                  ...(rewritten.size > 0 ? { rewritten } : {}),
                });
                // The previous version's release may outlive the manager's timeout.
                yield* retire(current.module, path);
                yield* reloadStale(id, path, candidate.root, stale);
              });
              // Validated before anything stops; on any failure the previous version keeps running,
              // unless the new one must stay because its migrations still run.
              yield* manager.replace(id, loaded.definition).pipe(
                Effect.tapError(error =>
                  Effect.gen(function* () {
                    if (!(error instanceof ReplaceFailed)) return yield* loaded.module.release;
                    if (error.current === "new") {
                      // The manager keeps the new definition: its modules must stay loaded.
                      yield* swapped;
                      log.error("plugin upgrade waits for the new version's migrations", { plugin: id, path });
                    } else if (error.restored) {
                      yield* loaded.module.release;
                    } else {
                      // The previous definition is back, and the new version may still be stopping.
                      // The reason is the plugin's own error: it goes to `failures`, not to the log.
                      log.error("plugin upgrade failed and the previous version did not restart", { plugin: id, path });
                      yield* retire(loaded.module, path);
                    }
                    if (!retrying && (error.failure === "locked" || error.failure === "pending")) {
                      yield* scheduleRetry(id, error.current);
                    }
                  })
                )
              );
              yield* swapped;
              failures.delete(path);
              // `replace` restarts only a running plugin; a failed one gets another chance, unless
              // someone disabled it meanwhile (checked under the manager's lock).
              if (Option.isSome(previous) && previous.value.state === "failed") {
                yield* Effect.ignore(manager.enable(id, { unlessDisabled: true }));
              }
              // A version that loaded but fails to start again makes the next automatic retry wait
              // longer, as a version that fails to load does.
              const started = yield* noteStart(id);
              if (started === "failed") {
                if (stale.length === 0) yield* backOff(path);
                // Said once while it keeps failing (the failure before this upgrade is the one the
                // last upgrade left); the manager logs each failure, with its cause.
                const failure = yield* startFailure(id);
                const failedBefore = Option.isSome(previous) ? previous.value.failure : undefined;
                const said = failingToStart.get(id);
                if (said === undefined || said !== failedBefore) {
                  log.warn("plugin upgraded but did not start", { plugin: id, path, reason: failure?.reason });
                }
                if (failure !== undefined) failingToStart.set(id, failure);
              } else {
                // A start that changed what the version depends on backed off instead.
                if (stale.length === 0 && started === "started") backoff.delete(path);
                log.info("plugin upgraded", { plugin: id, path });
              }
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
        yield* cancelRetry(id);
        yield* Effect.ignore(manager.unregister(id));
        installed.delete(id);
        failingToStart.delete(id);
        // A failed upgrade said the plugin still runs: it no longer does.
        forget(current.package.path);
        yield* retire(current.module, current.package.path);
        log.info("plugin uninstalled", { plugin: id, path: current.package.path });
      });

    // Closing the loader's scope stops its plugins and releases every module at once, the
    // retiring ones included: nothing of theirs keeps the process alive. The manager may be closed
    // already (its layer released first): unregistering then dies, and the modules go anyway.
    yield* Effect.addFinalizer(() =>
      lock.withPermits(1)(
        Effect.uninterruptible(
          Effect.gen(function* () {
            closed = true;
            yield* Effect.forEach([...retries.keys()], cancelRetry, { discard: true });
            const entries = [...installed];
            installed.clear();
            const modulesToRelease = [...entries.map(([, entry]) => entry.module), ...retiring.keys()];
            const fibers = [...retiring.values()].map(each => each.fiber);
            retiring.clear();
            yield* Effect.forEach(entries, ([id]) => Effect.catchCause(manager.unregister(id), () => Effect.void), {
              discard: true,
            }).pipe(
              Effect.ensuring(
                Effect.andThen(
                  Effect.forEach(fibers, fiber => Fiber.interrupt(fiber), { discard: true }),
                  Effect.forEach(modulesToRelease, module => module.release, { discard: true })
                )
              )
            );
          })
        )
      )
    );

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
        // In code point order, not the filesystem's: which of two packages registers first (the
        // one a conflict then favours) must not depend on the disk, nor differ between replicas.
        return { paths: paths.toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0)), problems };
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
        forgetListed(source.path, listed.success.problems);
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
      yield* Effect.forEach(failed, failure => report(failure), { discard: true });
      log.info("plugins discovered", { installed: statuses.length, failed: failed.length });
      return { installed: statuses, failed };
    });

    /**
     * Whether the package directory now leads somewhere else: a link switched to another release,
     * or a directory replaced by another one at the same path. Checked when the directory itself
     * changed, and on a rescan, which comes with no file names.
     */
    const moved = (path: string, read: Snapshot, changed: readonly string[], rescan: boolean): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        if (!rescan && !changed.includes(path)) return false;
        const now = yield* files.realPath(path);
        if (Option.isNone(now) || now.value !== read.root) return true;
        const identity = yield* files.identity(read.root);
        return Option.isSome(read.identity) && (Option.isNone(identity) || identity.value !== read.identity.value);
      });

    /** The files to compare: those that changed, or every file recorded on a rescan. */
    const toCompare = (read: Snapshot, path: string, changed: readonly string[], rescan: boolean) =>
      new Set([...changedFiles(path, read.root, changed), ...(rescan ? read.read.keys() : [])]);

    /**
     * Of `candidates`, the files whose contents differ from what the installed version runs, with
     * their digest now. The time of `package.json` does not count: the version's code may be what
     * wrote it back with the same contents (#22), and would at each reload.
     */
    const driftOf = (entry: Installed, candidates: Iterable<string>): Effect.Effect<Map<string, string>> =>
      Effect.gen(function* () {
        const { root } = entry.package;
        const drift = new Map<string, string>();
        // Read when it is compared: modules the plugin imported since it loaded count too.
        const loaded = new Set(yield* entry.module.files);
        for (const file of candidates) {
          const read = entry.snapshot.read.has(file);
          if (!read && !loaded.has(file)) continue;
          // A module imported after the load is compared with what it held before the load, the
          // closest to what it held when it was imported.
          const recorded = read ? entry.snapshot.read.get(file) : entry.snapshot.before.get(file);
          const now = yield* digestNow(file, root);
          if (recorded === undefined || !matches(now, recorded)) drift.set(file, now);
        }
        return drift;
      });

    /**
     * Whether changes below a package altered what its installed version runs: `own` when only
     * files its start changed did, as it left them.
     */
    const changedCode = (
      entry: Installed,
      changed: readonly string[],
      rescan: boolean
    ): Effect.Effect<"edited" | "own" | undefined> =>
      Effect.gen(function* () {
        const { path } = entry.package;
        if (yield* moved(path, entry.snapshot, changed, rescan)) return "edited";
        const drift = yield* driftOf(entry, toCompare(entry.snapshot, path, changed, rescan));
        if (drift.size === 0) return undefined;
        const writes = entry.startWrites;
        const itsOwn = [...drift].every(([file, now]) => {
          const left = writes?.get(file);
          return left !== undefined && matches(now, left);
        });
        return itsOwn ? "own" : "edited";
      });

    /**
     * Whether a code file of the package, or a file the version read, changed contents or appeared
     * since the version failed to start: any of them may hold its error, even a module it never
     * loaded (a lazy `import()` in `enable` that failed is neither read nor listed by the module).
     * A data file that only its code reads with `fs` does not count: its fix needs an `upgrade`
     * or an `enable`. Compared with the package
     * as the loader saw it once the start failed, so that what `enable` wrote before failing does
     * not count; when someone else started it (the host's `enableAll`, an admin's `enable`) or it
     * started since, with the package as it was before the load, and as the import left it.
     */
    const changedSinceStart = (
      entry: Installed,
      failure: PluginFailure,
      changed: readonly string[],
      rescan: boolean
    ): Effect.Effect<"edited" | "changed" | "appeared" | undefined> =>
      Effect.gen(function* () {
        const { path, root } = entry.package;
        const baseline = entry.failedStart?.failure === failure ? entry.failedStart : undefined;
        const { digests: before, existing } = baseline ?? {
          digests: entry.snapshot.before,
          existing: entry.snapshot.existing,
        };
        const candidates = rescan
          ? new Set([...before.keys(), ...(yield* loadableFiles(root))])
          : changedFiles(path, root, changed);
        // Read when it is compared: modules the version imported since it loaded count too.
        const loaded = new Set(yield* entry.module.files);
        let other: "changed" | "appeared" | undefined;
        for (const file of candidates) {
          if (!LOADABLE.test(file) || ignored(file, root)) continue;
          const read = loaded.has(file) || entry.snapshot.read.has(file);
          // Code, or a file the version read: data its code may keep writing once it failed (a
          // timer, a detached fiber, an enable that timed out) retries nothing.
          if (!CODE.test(file) && !read) continue;
          const earlier = before.get(file);
          if (earlier !== undefined) {
            if (matches(yield* digestNow(file, root), earlier)) continue;
            // Someone's edit of what it runs; other code (a lazy import, generated code) may be
            // what its own code keeps writing.
            if (read) return "edited";
            other = "changed";
          } else if (!existing.has(file) && (yield* files.isFile(file))) {
            // A file the attempt created itself (in `existing`) is its own output, not a fix.
            other ??= "appeared";
          }
        }
        return other;
      });

    /**
     * Whether a failed attempt is worth another one, and why: a file it depends on was edited (its
     * error may be in any loadable file), or the package moved, which is someone's fix; or a
     * loadable file appeared, which may be the one it was missing, or one the plugin wrote.
     */
    const worthRetrying = (
      failed: Snapshot,
      path: string,
      changed: readonly string[],
      rescan: boolean,
      { running = false } = {}
    ): Effect.Effect<"edited" | "changed" | "appeared" | undefined> =>
      Effect.gen(function* () {
        if (yield* moved(path, failed, changed, rescan)) return "edited";
        let other: "changed" | "appeared" | undefined;
        for (const file of toCompare(failed, path, changed, rescan)) {
          // While a version runs (a failed upgrade), only code and what the attempt read count:
          // the data its code keeps writing retries nothing, and other code waits the delay.
          const read = !running || failed.imported?.has(file) === true;
          if (running && !read && !CODE.test(file)) continue;
          const recorded = failed.read.get(file);
          if (recorded !== undefined) {
            // `touch package.json` retries a package that failed to load, when no code of it runs:
            // neither a version (a failed upgrade) nor a stopped one not released yet.
            const time = !running && !retiringAt(path);
            const now = yield* digestNow(file, failed.root);
            if (matches(now, recorded, time)) continue;
            // Changed while the attempt ran, and left so: maybe its own doing, as for other code.
            const left = failed.during?.get(file);
            if (read && (left === undefined || !matches(now, left, time))) return "edited";
            other = "changed";
          } else if (LOADABLE.test(file) && !failed.existing.has(file) && (yield* files.isFile(file))) {
            other ??= "appeared";
          }
        }
        return other;
      });

    /**
     * Whether changes call for an upgrade of an installed package, and how long it waits first:
     * not at all for someone's edit of a file the running version read; the first retry delay for
     * an edit of a file that a version that failed to start read (someone's fix); the growing
     * delay for what the plugin itself may cause (other code it changes or creates, files it
     * rewrote before failing to start, a version that changed while it loaded).
     */
    const upgradeFor = (
      entry: Installed,
      changed: readonly string[],
      rescan: boolean
    ): Effect.Effect<"none" | "short" | "growing" | undefined> =>
      Effect.gen(function* () {
        const { id, path } = entry.package;
        const failure = yield* startFailure(id);
        const failing = failure !== undefined;
        if (failure !== undefined && entry.retry === undefined) {
          // Not the loaded snapshot: `enable` may have rewritten a module it read before failing.
          if (entry.stale === true && (yield* changedCode(entry, changed, rescan)) !== undefined) return "growing";
          if (yield* moved(path, entry.snapshot, changed, rescan)) return "short";
          // Only an edit of what it read waits the first delay: other code may be its own output.
          const why = yield* changedSinceStart(entry, failure, changed, rescan);
          return why === undefined ? undefined : why === "edited" ? "short" : "growing";
        }
        // A failed upgrade: `worthRetrying` tells, as for a package that failed to load.
        const retry =
          entry.retry === undefined
            ? undefined
            : yield* worthRetrying(entry.retry, path, changed, rescan, { running: true });
        const code = yield* changedCode(entry, changed, rescan);
        if (retry === undefined && !code) return undefined;
        if (failing) return retry === "edited" ? "short" : "growing";
        if (entry.stale === true) return "growing";
        // Someone's edit of what runs, or of what the failed attempt read, upgrades at once; what
        // the version's start wrote waits the growing delay.
        return retry === "edited" || code === "edited" ? "none" : "growing";
      });

    /** Whether a failure only says the plugin is installed already, from this very path. */
    const installedThere = (path: string, error: LoadFailure["error"]) =>
      error instanceof DuplicatePlugin && installed.get(error.id)?.package.path === path;

    /** Applies a batch of changes of the plugins directory. */
    const reconcile = (
      directory: string,
      changes: readonly string[],
      later: (files: readonly string[], wait: number) => void
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        // A watcher whose scope outlives the loader does nothing any more.
        if (closed) return;
        const exists = yield* files.isDirectory(directory);
        const listed = exists
          ? yield* Effect.result(listDirectory(directory))
          : Result.succeed<{ readonly paths: string[]; readonly problems: LoadFailure[] }>({ paths: [], problems: [] });
        if (Result.isFailure(listed)) return yield* report({ path: directory, error: listed.failure }, { quiet: true });
        forgetListed(directory, listed.success.problems);
        yield* Effect.forEach(listed.success.problems, problem => report(problem, { quiet: true }), { discard: true });
        const present = new Set(listed.success.paths);
        const rescan = changes.includes("");
        const absolute = [...new Set(changes)].map(change => join(directory, change));
        const inSlot = (path: string) => {
          const slot = isWithin(path, directory) ? slotOf(relative(directory, path)) : undefined;
          return slot !== undefined && join(directory, slot) === path;
        };
        /**
         * Whether an automatic retry of `path` may run now. If not, the changes that call for it
         * (or a rescan) come back once the delay has passed.
         */
        const ready = (path: string, growing = true) =>
          Effect.gen(function* () {
            const wait = yield* waitFor(path, growing);
            if (wait <= 0) return true;
            const mine = absolute.filter(change => change !== path && isWithin(change, path));
            later(mine.length > 0 ? mine.map(change => relative(directory, change)) : [""], wait);
            return false;
          });
        // Only the packages that sit in a slot of the directory: one installed from a nested path
        // is not the watcher's to remove.
        for (const entry of [...installed.values()].filter(({ package: { path } }) => inSlot(path))) {
          const { id, path } = entry.package;
          if (present.has(path)) {
            const wait = yield* upgradeFor(entry, absolute, rescan);
            if (wait === undefined) continue;
            if (wait !== "none" && !(yield* ready(path, wait === "growing"))) continue;
            const candidate = yield* Effect.result(readCandidate(path));
            const replaced = Result.isSuccess(candidate) && Option.getOrUndefined(candidate.success)?.id !== id;
            if (!replaced) {
              // Decided again under the lock, always: an explicit `upgrade` of the same change may
              // have run meanwhile, or an admin may have enabled or disabled the plugin. An invalid
              // manifest fails the upgrade and keeps the running version.
              const upgraded = yield* Effect.result(
                serialized(
                  Effect.gen(function* () {
                    const now = installed.get(id);
                    if (now === undefined) return;
                    const again = yield* upgradeFor(now, absolute, rescan);
                    if (again === undefined) return;
                    // It may need a delay now (the plugin failed to start meanwhile): the changes
                    // then come back once it has passed.
                    if (again !== "none" && !(yield* ready(path, again === "growing"))) return;
                    yield* upgrade(id);
                  })
                )
              );
              if (Result.isFailure(upgraded)) yield* report({ path, error: upgraded.failure }, { quiet: true });
              continue;
            }
          }
          // Removed, no longer a plugin, or now another plugin: the new one is added below.
          yield* Effect.ignore(serialized(uninstall(id)));
        }
        // Forget the failures of packages that are gone, once they are uninstalled, and what a
        // plugin refused for a subject claimed: it no longer contests it.
        for (const path of new Set([...failures.keys(), ...attempts.keys(), ...held.keys()])) {
          if (inSlot(path) && !present.has(path) && !isInstalledAt(path, Option.none())) {
            yield* withdrawClaimsAt(path);
            failures.delete(path);
            attempts.delete(path);
            backoff.delete(path);
            held.delete(path);
          }
        }
        for (const path of present) {
          const touched = rescan || absolute.some(change => isWithin(change, path) || isWithin(path, change));
          if (!touched || isInstalledAt(path, Option.none())) continue;
          const kept = held.get(path);
          if (kept !== undefined) {
            const root = Option.getOrElse(yield* files.realPath(path), () => path);
            // Uninstalled on request: back only once its `package.json` changes.
            // Its time does not count while code of the version it stopped may still run.
            if (matches(yield* digestNow(join(root, "package.json"), root), kept, !retiringAt(path))) continue;
            held.delete(path);
          }
          const failed = attempts.get(path);
          if (failed !== undefined) {
            const why = yield* worthRetrying(failed, path, absolute, false);
            if (!rescan && why === undefined) continue;
            // An edit of a file it depends on retries at once; anything else waits the delay.
            if (why !== "edited" && !(yield* ready(path))) continue;
          }
          const added = yield* Effect.result(serialized(add(path)));
          if (Result.isFailure(added)) {
            if (!installedThere(path, added.failure)) yield* report({ path, error: added.failure }, { quiet: true });
          } else if (Option.isSome(added.success)) {
            // Outside the lock: an admin may have disabled it already, or the host started to stop.
            yield* Effect.ignore(manager.enable(added.success.value.id, { unlessDisabled: true }));
            yield* noteStart(added.success.value.id);
          }
        }
      }).pipe(
        // The watcher must outlive a defect in one batch.
        Effect.catchCause(cause =>
          Effect.sync(() =>
            log.error("plugin watcher batch failed", { directory, error: errorType(Cause.squash(cause)) })
          )
        )
      );

    const watch = Effect.gen(function* () {
      if (closed) return yield* Effect.die(new Error("The plugin loader is closed"));
      if (options.directory === undefined) return;
      const directory = resolve(options.directory);
      const changes = yield* Queue.unbounded<string>();
      /** The system watch on the directory as it is now, and what identifies that directory. */
      let armed: { readonly scope: Scope.Closeable; readonly identity: string; stale: boolean } | undefined;
      const listener = {
        onChange: (path: string) => {
          // Changes in `node_modules` and hidden directories (caches, VCS metadata) are not
          // watched; the files a plugin loads from its dependencies are not compared either.
          if (path.split(sep).some(segment => segment === "node_modules" || segment.startsWith("."))) return;
          Queue.offerUnsafe(changes, path);
        },
        onClose: (error?: FileSystemError) => {
          log.error("plugin watcher stopped", { directory, ...(error ? { error: errorType(error.cause) } : {}) });
          // The next check sets the watch again, even on the same directory.
          if (armed) armed.stale = true;
          Queue.offerUnsafe(changes, "");
        },
      };
      const arm = (identity: string) =>
        Effect.gen(function* () {
          const scope = yield* Scope.make();
          yield* files.watch(directory, listener).pipe(
            Scope.provide(scope),
            Effect.tapError(() => Scope.close(scope, Exit.void))
          );
          armed = { scope, identity, stale: false };
        });
      const disarm = Effect.suspend(() => {
        const current = armed;
        armed = undefined;
        return current ? Scope.close(current.scope, Exit.void) : Effect.void;
      });
      yield* Effect.addFinalizer(() => disarm);

      /** Whether a system watch was ever set, and whether the last attempt to set one failed. */
      const arming = { done: false, failing: false };
      const identity = yield* files.identity(directory);
      // Not there yet: the checks below set the watch once it appears, and rescan it.
      if (Option.isSome(identity)) {
        yield* arm(identity.value);
        arming.done = true;
      } else log.warn("plugin directory missing, watching for it", { directory });

      /**
       * A system watch follows the directory it was set on: renamed away or removed, it reports
       * nothing more, and it may stop on its own. Watch the directory that is at the path now, and
       * compare it with what runs.
       */
      const follow = Effect.gen(function* () {
        const now = yield* files.identity(directory);
        const current = armed;
        if (current && !current.stale && Option.isSome(now) && now.value === current.identity) return;
        if (current) {
          yield* disarm;
          if (!current.stale) {
            log.error("plugin watcher stopped", {
              directory,
              reason: Option.isNone(now) ? "the directory was removed" : "the directory was replaced",
            });
          }
          Queue.offerUnsafe(changes, "");
        }
        if (Option.isNone(now)) return;
        const set = yield* Effect.result(arm(now.value));
        if (Result.isFailure(set)) {
          // Tried again at each check (EACCES, ENOSPC...): reported once until it works.
          if (!arming.failing) {
            log.warn("plugin watcher could not be set", { directory, error: errorType(set.failure.cause) });
          }
          arming.failing = true;
          return;
        }
        log.info(arming.done ? "plugin watcher armed again" : "plugin watcher armed", { directory });
        arming.done = true;
        arming.failing = false;
        Queue.offerUnsafe(changes, "");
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
      const round = Effect.gen(function* () {
        const batched = yield* batch;
        /** Changes to bring back once a retry's delay has passed. */
        const delayed: { readonly paths: readonly string[]; readonly wait: number }[] = [];
        yield* reconcile(directory, batched, (paths, wait) => delayed.push({ paths, wait }));
        yield* Effect.forEach(
          delayed,
          ({ paths, wait }) =>
            Effect.forkScoped(
              Effect.andThen(
                Effect.sleep(wait),
                Effect.sync(() => paths.forEach(path => Queue.offerUnsafe(changes, path)))
              )
            ),
          { discard: true }
        );
      });
      yield* Effect.forkScoped(Effect.forever(round));
      // A stale version reloads through the watcher, on the same path as a change of its files.
      offer = absolutes => {
        for (const path of absolutes) {
          if (isWithin(path, directory)) Queue.offerUnsafe(changes, relative(directory, path));
        }
      };
      // Versions that went stale before the watcher started (loaded by `discover`) reload now.
      offer(pendingStale.splice(0));
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          offer = undefined;
        })
      );
      log.info("watching plugins", { directory });
    });

    return {
      discover: serialized(discover),
      // Each failure is recorded under the lock: recorded after it, it could undo what a watcher
      // batch that ran in between cleared (the package removed meanwhile).
      install: path =>
        serialized(
          Effect.andThen(
            Effect.sync(() => held.delete(resolve(path))),
            install(resolve(path))
          ).pipe(
            // Already installed from this path (the watcher came first): not a failure of it.
            Effect.tapError(error =>
              installedThere(resolve(path), error) ? Effect.void : report({ path: resolve(path), error })
            )
          )
        ),
      upgrade: id =>
        serialized(
          upgrade(id).pipe(
            Effect.tapError(error =>
              Effect.suspend(() => {
                const path = installed.get(id)?.package.path;
                return path === undefined ? Effect.void : report({ path, error });
              })
            )
          )
        ),
      uninstall: id =>
        serialized(
          Effect.gen(function* () {
            const entry = installed.get(id);
            yield* uninstall(id);
            // Asked for: the watcher leaves the package until its `package.json` changes.
            if (entry) {
              const { path, root } = entry.package;
              held.set(path, yield* digestNow(join(root, "package.json"), root));
            }
          })
        ),
      packages: Effect.sync(() => [...installed.values()].map(entry => entry.package)),
      failures: Effect.sync(() => [...failures.values()]),
      watch,
    };
  });

/**
 * What a failure says, as far as its date goes. A `ReplaceFailed`'s reason is the manager's
 * message for the new version's failure, which may change at each attempt (a duration, the
 * services it waits for): its outcome is what stays the same.
 */
function signature(error: LoadFailure["error"]): string {
  if (error instanceof ReplaceFailed) {
    return [error.name, error.id, error.failure ?? "", error.current, String(error.restored)].join(" ");
  }
  return `${error.name} ${error.message}`;
}

/**
 * Whether a digest taken now matches a recorded one. That of `package.json` ends with its
 * modification time, which counts only with `time`.
 */
function matches(now: string, recorded: string, time = false): boolean {
  return time ? now === recorded : contentsOf(now) === contentsOf(recorded);
}

/** The contents part of a recorded digest: that of `package.json` ends with `@<modification time>`. */
function contentsOf(digest: string): string {
  const at = digest.lastIndexOf("@");
  return at === -1 ? digest : digest.slice(0, at);
}

function millis(input: Duration.Input | undefined, fallback: Duration.Input): number {
  return Duration.toMillis(Duration.fromInputUnsafe(input ?? fallback));
}

/** Whether a path below a package is in its `node_modules` or a hidden directory. */
function ignored(path: string, root: string): boolean {
  return relative(root, path)
    .split(sep)
    .some(segment => segment === "node_modules" || segment.startsWith("."));
}

/** Only the package's own files: its dependencies are not watched, and are most of what it loads. */
function own(root: string, read: Iterable<string>): string[] {
  return [...new Set(read)].filter(file => isWithin(file, root) && !ignored(file, root));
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

const writeLog = (level: "info" | "warn" | "error") => (message: string, data?: Readonly<Record<string, unknown>>) => {
  const line = { time: new Date().toISOString(), level, component: "plugin-loader", message };
  // The loader's fields first in the line, and last to be set: no field can replace them.
  console[level](JSON.stringify(Object.assign({ ...line }, withoutErrors(data), line)));
};

const consoleLogger: Logger = { info: writeLog("info"), warn: writeLog("warn"), error: writeLog("error") };
