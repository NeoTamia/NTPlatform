/**
 * The playground host: the plugin manager, the plugin loader, the HTTP layer and the periodic retry
 * of failed plugins, wired together. Nothing here listens or reads the environment, so tests build
 * the same host as `index.ts`.
 *
 * @module
 */
import { PluginManager, type PluginMigrator, retryFailedPlugins } from "@neotamia/ntplatform-core";
import { PluginLoader, type PluginLoaderOptions } from "@neotamia/ntplatform-core/discovery";
import { bunPluginLoader } from "@neotamia/ntplatform-core/discovery/bun";
import {
  RequestAbilities,
  createHttpApp,
  log as defaultLog,
  makePluginRoutes,
  type Log,
} from "@neotamia/ntplatform-http";
import type { PluginDefinition } from "@neotamia/ntplatform-sdk";
import { PluginDatabase, type PluginDatabaseShape } from "@neotamia/ntplatform-sdk/database";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { Context, Duration, Effect, Exit, Layer, ManagedRuntime, Scope } from "effect";

/** Where plugin packages are discovered at boot (see `PluginLoaderOptions`), and whether to watch. */
export interface HostDiscovery extends PluginLoaderOptions {
  /** Installs, upgrades and uninstalls the packages of `directory` as it changes. Defaults to false. */
  readonly watch?: boolean;
}

export interface HostOptions {
  readonly corsOrigins: readonly (string | RegExp)[];
  /** Bearer token of the admin API; see `RequestAbilities.bearerToken`. */
  readonly adminToken: string | undefined;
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
   * never cut halfway, and one may last as long as a plugin's migrations: past this wait, `stop`
   * logs it and stops the plugins anyway. Defaults to 5 seconds.
   */
  readonly stopTimeout?: Duration.Input;
  readonly log?: Log;
}

/** Bun closes a connection that stays silent longer than this, and accepts at most 255 seconds. */
const maxIdleTimeoutSeconds = 255;

/** The bounds of one plugin's lifecycle steps, as the manager runs them. */
export interface LifecycleTimeouts {
  readonly enableTimeout: Duration.Input;
  readonly disableTimeout: Duration.Input;
  readonly migrationTimeout: Duration.Input;
}

/**
 * Idle timeout of the listener, in seconds. The admin API is synchronous: `POST .../enable` answers
 * once the plugin, and every plugin waiting for its services, has started; an enable waits for the
 * previous release of the plugin and for its migrations. Each of those steps is bounded, so the
 * worst case is one release, one migration run and one enable per plugin, plus a margin, capped at
 * Bun's maximum. Bun's default (10 seconds) would cut a slow enable.
 */
export function idleTimeoutSeconds(plugins: number, timeouts: LifecycleTimeouts): number {
  const perPlugin =
    Duration.toSeconds(timeouts.enableTimeout) +
    Duration.toSeconds(timeouts.disableTimeout) +
    Duration.toSeconds(timeouts.migrationTimeout);
  return Math.min(maxIdleTimeoutSeconds, Math.ceil(perPlugin * Math.max(1, plugins) + 5));
}

export async function createHost(options: HostOptions) {
  const log = options.log ?? defaultLog;
  const stopTimeout = Duration.fromInputUnsafe(options.stopTimeout ?? "5 seconds");
  const timeouts: LifecycleTimeouts = {
    enableTimeout: options.enableTimeout ?? "10 seconds",
    disableTimeout: options.disableTimeout ?? "10 seconds",
    migrationTimeout: options.migrationTimeout ?? "5 minutes",
  };
  const routes = makePluginRoutes(options.drainTimeout === undefined ? {} : { drainTimeout: options.drainTimeout });
  const http = Context.make(Http, routes.http);
  const services = options.database ? Context.add(http, PluginDatabase, options.database) : http;
  const managerLayer = PluginManager.layer({ services, ...timeouts }).pipe(
    Layer.provide(options.migrator ?? Layer.empty)
  );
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
      RequestAbilities.bearerToken(options.adminToken)
    )
  );
  const plugins = await runtime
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
            Effect.catch(error => Effect.sync(() => log("error", "plugins.watch.failed", { errorType: error.name })))
          );
        }
        yield* Scope.provide(
          retryFailedPlugins(options.retryInterval === undefined ? {} : { interval: options.retryInterval }),
          background
        );
        return (yield* manager.list).length;
      })
    )
    .catch(async (error: unknown) => {
      await runtime.dispose();
      throw error;
    });
  const app = createHttpApp({
    runtime,
    routes,
    corsOrigins: options.corsOrigins,
    ...(options.isReady ? { isReady: options.isReady } : {}),
    log,
  });
  return {
    app,
    runtime,
    /** From the plugins at boot: the listener's idle timeout cannot change once it listens. */
    idleTimeout: idleTimeoutSeconds(plugins, timeouts),
    /**
     * Stops the watcher and the retries (waiting at most `stopTimeout` for an operation of the
     * loader that runs), then the listener and every plugin together, then the runtime. The listener waits for open connections, and only stopping the plugins ends their
     * requests and cuts their streams: one after the other, an open SSE stream would hold the
     * listener until the shutdown deadline. The runtime goes last: disposing it interrupts the
     * request fibers, which would answer 500. It closes the loader (which unregisters its plugins
     * and releases their modules), then the manager.
     */
    async stop(): Promise<void> {
      const stopped = await Promise.race([
        Effect.runPromise(Scope.close(background, Exit.void)).then(() => true),
        Bun.sleep(Duration.toMillis(stopTimeout)).then(() => false),
      ]);
      if (!stopped) log("warn", "shutdown.plugin_watcher.timeout");
      await Promise.all([app.stop(), runtime.runPromise(PluginManager.use(manager => manager.disableAll))]);
      await runtime.dispose();
    },
  };
}

export type Host = Awaited<ReturnType<typeof createHost>>;
