/**
 * The playground host: the plugin manager, the plugin loader, the HTTP layer and the periodic retry
 * of failed plugins, wired together. Nothing here listens or reads the environment, so tests build
 * the same host as `index.ts`.
 *
 * @module
 */
import {
  PluginManager,
  type PluginDeclaration,
  type PluginMigrator,
  errorType,
  retryFailedPlugins,
} from "@neotamia/ntplatform-core";
import { PluginLoader, type PluginLoaderOptions } from "@neotamia/ntplatform-core/discovery";
import { bunPluginLoader } from "@neotamia/ntplatform-core/discovery/bun";
import {
  RequestAbilities,
  createHttpApp,
  describeLoadFailures,
  describeReloadFailure,
  log as defaultLog,
  makePluginRoutes,
  type HostRoute,
  type Log,
} from "@neotamia/ntplatform-http";
import type { PluginDefinition } from "@neotamia/ntplatform-sdk";
import { Cache, CacheStore, makeCache } from "@neotamia/ntplatform-sdk/cache";
import { PluginDatabase, type PluginDatabaseShape } from "@neotamia/ntplatform-sdk/database";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { Jobs, type JobsBackend } from "@neotamia/ntplatform-sdk/jobs";
import { Context, Duration, Effect, Exit, Layer, ManagedRuntime, Option, Scope } from "effect";

/** Where plugin packages are discovered at boot (see `PluginLoaderOptions`), and whether to watch. */
export interface HostDiscovery extends PluginLoaderOptions {
  /** Installs, upgrades and uninstalls the packages of `directory` as it changes. Defaults to false. */
  readonly watch?: boolean;
}

/**
 * An authentication backend, as the host wires it: what replaces the admin token. The host knows
 * nothing else about it, so that a host without one never loads it.
 */
export interface HostAuth {
  /** The port the HTTP layer asks who the caller is and what they may do. */
  readonly abilities: Layer.Layer<RequestAbilities>;
  /** Its own endpoints, mounted next to the admin API. */
  readonly routes?: readonly HostRoute[];
  /** It authenticates with cookies: the CORS origins may send credentialed requests. */
  readonly cookies?: boolean;
  /**
   * Stores the subjects and roles that plugins declare: called once the plugins started, then
   * whenever what they declare changes (a plugin installed, upgraded or removed while the host
   * runs). It gets every registered plugin's declarations, the complete set each time.
   */
  readonly syncPluginRoles?: (
    declarations: ReadonlyMap<string, PluginDeclaration>,
    /** Subjects two plugins claimed with no owner on record: see `PluginManager.contestedSubjects`. */
    contested: ReadonlySet<string>
  ) => Promise<void>;
  /**
   * The plugin the backend recorded as the owner of a subject: the plugin manager refuses any other
   * plugin that claims it, whichever loads first.
   */
  readonly subjectOwner?: (subject: string) => string | undefined;
}

export interface HostOptions {
  readonly corsOrigins: readonly (string | RegExp)[];
  /** Bearer token of the admin API; see `RequestAbilities.bearerToken`. With `auth`, the backend composes it itself (`RequestAbilities.bearerTokenOr`). */
  readonly adminToken: string | undefined;
  /** The authentication backend. Without it, only the bearer of `adminToken` may do anything. */
  readonly auth?: HostAuth;
  readonly isReady?: () => Promise<boolean>;
  /** Plugins registered at boot before the discovered ones, as definitions: for tests. */
  readonly plugins?: readonly PluginDefinition[];
  /** Plugin packages to load. Without it, only `plugins` run. */
  readonly discovery?: HostDiscovery;
  /** Runs the plugins' migrations. Without it, a plugin that declares migrations fails. */
  readonly migrator?: Layer.Layer<PluginMigrator>;
  /** The database plugins may require. */
  readonly database?: PluginDatabaseShape;
  /**
   * The cache backend behind the `Cache` service plugins may require. Built before the plugins
   * start and released after they stop. Without it, a plugin that requires `Cache` waits.
   */
  readonly cache?: Layer.Layer<CacheStore, unknown>;
  /**
   * Opens the jobs backend plugins may require (`Jobs`), see `loadJobsBackend`. It opens before
   * the plugins start and closes after they all stopped. Without it, a plugin that requires `Jobs`
   * waits for it.
   */
  readonly jobs?: Effect.Effect<JobsBackend, never, Scope.Scope>;
  /**
   * How often the plugins whose failure may pass (`locked`, `pending`, `interrupted`) are retried,
   * and how old such a failure must be. Defaults to 30 seconds.
   */
  readonly retryInterval?: Duration.Input;
  /** How long a plugin's `enable` may run. Defaults to 10 seconds. */
  readonly enableTimeout?: Duration.Input;
  /** How long a plugin's release may run before the manager moves on. Defaults to 10 seconds. */
  readonly disableTimeout?: Duration.Input;
  /** How long an enable waits for the plugin's migrations. Defaults to 5 minutes, like the core. */
  readonly migrationTimeout?: Duration.Input;
  /** How long a disabled plugin's in-flight requests get to finish. Defaults to 5 seconds. */
  readonly drainTimeout?: Duration.Input;
  /**
   * How long `stop` waits for the watcher and the retries to stop. An operation of the loader is
   * never cut halfway (the manager cuts its waits short, but loading a module is not one of them):
   * past this wait, `stop` logs it and stops the plugins anyway. Defaults to 5 seconds.
   */
  readonly stopTimeout?: Duration.Input;
  /**
   * How long stopping the plugins may take in all, counted from the start of `stop` (the wait for
   * the watcher included): see the manager's `shutdownTimeout`. Defaults to 15 seconds.
   */
  readonly shutdownTimeout?: Duration.Input;
  readonly log?: Log;
}

/**
 * Idle timeout of the listener, in seconds: Bun's maximum. The admin API is synchronous: `POST
 * .../enable` answers once the plugin, and every plugin waiting for its services, has started, after
 * the previous release of the plugin and its migrations. With plugins installed while the host
 * runs, how many there will be is not known when it starts listening, and the default migration
 * timeout (5 minutes) alone exceeds the maximum anyway. Bun's default (10 seconds) would cut a slow
 * enable.
 */
export const IDLE_TIMEOUT_SECONDS = 255;

/**
 * How long the listener may still wait for open connections once every plugin has stopped, in
 * milliseconds: plugin requests ended with their plugin, so what is left is cut.
 */
const LISTENER_GRACE_MS = 1_000;

/** The bounds of one plugin's lifecycle steps, and of the shutdown, as the manager runs them. */
interface LifecycleTimeouts {
  readonly enableTimeout: Duration.Input;
  readonly disableTimeout: Duration.Input;
  readonly migrationTimeout: Duration.Input;
  readonly shutdownTimeout: Duration.Input;
}

export async function createHost(options: HostOptions) {
  const log = options.log ?? defaultLog;
  const stopTimeout = Duration.fromInputUnsafe(options.stopTimeout ?? "5 seconds");
  const timeouts: LifecycleTimeouts = {
    enableTimeout: options.enableTimeout ?? "10 seconds",
    disableTimeout: options.disableTimeout ?? "10 seconds",
    migrationTimeout: options.migrationTimeout ?? "5 minutes",
    shutdownTimeout: options.shutdownTimeout ?? "15 seconds",
  };
  const routes = makePluginRoutes(options.drainTimeout === undefined ? {} : { drainTimeout: options.drainTimeout });
  const http = Context.make(Http, routes.http);
  const withDatabase = options.database ? Context.add(http, PluginDatabase, options.database) : http;
  // The jobs backend outlives the plugins: their workers give their jobs back through it when they
  // stop.
  const jobsScope = Effect.runSync(Scope.make());
  const closeJobs = () => Effect.runPromise(Scope.close(jobsScope, Exit.void));
  const jobs = options.jobs ? await Effect.runPromise(Scope.provide(options.jobs, jobsScope)) : undefined;
  const services = jobs ? Context.add(withDatabase, Jobs, jobs.jobs) : withDatabase;
  // The backend is provided below the manager: it is built first and released last, once every
  // plugin stopped. A backend that cannot start (Redis unreachable) fails the host's startup.
  // The plugin manager reports each change of its registry; the role sync below waits for it.
  let registryPending = false;
  let wakeRegistry: (() => void) | undefined;
  const registryChanged = () => {
    registryPending = true;
    wakeRegistry?.();
  };
  const managerLayer = Layer.unwrap(
    Effect.map(Effect.serviceOption(CacheStore), store =>
      PluginManager.layer({
        services: Option.match(store, {
          onNone: () => services,
          onSome: backend => Context.add(services, Cache, makeCache(backend)),
        }),
        ...(options.auth?.subjectOwner ? { subjectOwner: options.auth.subjectOwner } : {}),
        onRegistryChange: registryChanged,
        ...timeouts,
      })
    )
  ).pipe(Layer.provide(options.migrator ?? Layer.empty), Layer.provide(Layer.orDie(options.cache ?? Layer.empty)));
  const { watch = false, ...discovery } = options.discovery ?? { allow: {} };
  // Without sources the loader finds nothing and watches nothing; it is there either way.
  const loaderLayer = bunPluginLoader(discovery);
  // The watcher and the retries live in this scope, closed before the plugins stop: neither may
  // start a plugin during a shutdown. Disposing the runtime closes it too, before the loader.
  const background = Effect.runSync(Scope.make());
  const closesBackground = Layer.effectDiscard(Effect.addFinalizer(() => Scope.close(background, Exit.void)));
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      Layer.provideMerge(closesBackground, Layer.provideMerge(loaderLayer, managerLayer)),
      options.auth?.abilities ?? RequestAbilities.bearerToken(options.adminToken)
    )
  );
  const syncPluginRoles = options.auth?.syncPluginRoles;
  await runtime
    .runPromise(
      Effect.gen(function* () {
        const manager = yield* PluginManager;
        const loader = yield* PluginLoader;
        // Registration only fails on a duplicate id or service, which is a wiring bug: let it throw.
        yield* Effect.forEach(options.plugins ?? [], plugin => manager.register(plugin), { discard: true });
        // A package that does not load is logged and kept in `loader.failures`; the others go on.
        yield* loader.discover;
        yield* manager.enableAll;
        if (watch) {
          // As `discover` does for a directory it cannot read: logged, and the API goes on. A
          // directory that does not exist yet is watched for by the loader itself.
          yield* Scope.provide(loader.watch, background).pipe(
            Effect.catch(error =>
              Effect.sync(() => log("error", "plugins.watch.failed", { errorType: errorType(error) }))
            )
          );
        }
        yield* Scope.provide(
          retryFailedPlugins(options.retryInterval === undefined ? {} : { interval: options.retryInterval }),
          background
        );
        if (syncPluginRoles) {
          // Checked as often as failed plugins are retried: the roles of a plugin installed while
          // the host runs are stored within that delay. Only a changed set reaches the backend.
          let synced: string | undefined;
          const sync = Effect.gen(function* () {
            const declarations = yield* manager.declarations;
            const contested = yield* manager.contestedSubjects;
            const key = JSON.stringify([[...declarations], [...contested]]);
            if (key === synced) return;
            yield* Effect.tryPromise(() => syncPluginRoles(declarations, contested)).pipe(
              Effect.tap(() => Effect.sync(() => void (synced = key))),
              Effect.catch(error =>
                Effect.sync(() => log("error", "auth.roles.sync_failed", { errorType: errorType(error) }))
              )
            );
          });
          yield* sync;
          // Again on every change of the plugin registry (an install, an upgrade, an uninstall),
          // and periodically as a safety net.
          const interval = Duration.fromInputUnsafe(options.retryInterval ?? "30 seconds");
          const changed = Effect.callback<void>(resume => {
            if (registryPending) return resume(Effect.void);
            wakeRegistry = () => resume(Effect.void);
            return Effect.sync(() => void (wakeRegistry = undefined));
          });
          const nextSync = Effect.race(Effect.sleep(interval), changed).pipe(
            Effect.andThen(Effect.sync(() => void ((registryPending = false), (wakeRegistry = undefined)))),
            Effect.andThen(sync)
          );
          yield* Effect.forkIn(Effect.forever(nextSync), background);
        }
      })
    )
    .catch(async (error: unknown) => {
      await runtime.dispose();
      await closeJobs();
      throw error;
    });
  const loader = await runtime.runPromise(PluginLoader);
  const app = createHttpApp({
    runtime,
    routes,
    // A failure at the path of an installed package is a new version that did not load.
    loadFailures: Effect.map(Effect.all([loader.failures, loader.packages]), ([failures, packages]) =>
      describeLoadFailures(failures, { ...discovery, installed: packages.map(({ path }) => path) })
    ),
    // The loader's `upgrade`: reloads what an operator changed outside the package.
    reloadPlugin: id =>
      Effect.gen(function* () {
        const path = (yield* loader.packages).find(each => each.id === id)?.path ?? "";
        return yield* loader.upgrade(id).pipe(Effect.mapError(error => describeReloadFailure(error, path, discovery)));
      }),
    corsOrigins: options.corsOrigins,
    corsCredentials: options.auth?.cookies ?? false,
    hostRoutes: options.auth?.routes ?? [],
    ...(options.isReady ? { isReady: options.isReady } : {}),
    log,
  });
  return {
    app,
    runtime,
    idleTimeout: IDLE_TIMEOUT_SECONDS,
    /**
     * Stops the host within `shutdownTimeout`, plus a second for the listener. First the manager
     * halts: the operation that runs stops waiting (an admin's enable answers), the migrations
     * that run are cancelled and rolled back, and no plugin starts any more; the jobs backend
     * halts too, its workers taking no new job (stopping a plugin gives its running jobs a grace
     * period, then gives them back to their queue). Then the watcher and
     * the retries stop (waiting at most `stopTimeout` for an operation of the loader that runs),
     * then the listener and every plugin together, then the runtime. The listener waits for open
     * connections, and only stopping the plugins ends their requests and cuts their streams: one
     * after the other, an open SSE stream would hold the listener until the shutdown deadline.
     * Connections still open a second after the plugins stopped are cut. The runtime goes last:
     * disposing it interrupts the request fibers, which would answer 500. It closes the loader
     * (which unregisters its plugins and releases their modules), then the manager, and the jobs
     * backend closes last. A release
     * still running past the budget is a detached fiber that the dispose does not wait for: the
     * process exit that follows `stop` cuts it.
     */
    async stop(): Promise<void> {
      await runtime.runPromise(PluginManager.use(manager => manager.halt));
      // Workers take no new job from now on; the running ones go on until their plugin stops.
      if (jobs) await Effect.runPromise(jobs.halt);
      const stopped = await Promise.race([
        Effect.runPromise(Scope.close(background, Exit.void)).then(() => true),
        Bun.sleep(Duration.toMillis(stopTimeout)).then(() => false),
      ]);
      if (!stopped) log("warn", "shutdown.plugin_watcher.timeout");
      const listener = Promise.resolve(app.stop());
      await runtime.runPromise(PluginManager.use(manager => manager.disableAll));
      const closed = await Promise.race([listener.then(() => true), Bun.sleep(LISTENER_GRACE_MS).then(() => false)]);
      if (!closed) {
        log("warn", "shutdown.listener.forced");
        await app.stop(true);
      }
      await runtime.dispose();
      await closeJobs();
    },
  };
}

export type Host = Awaited<ReturnType<typeof createHost>>;
