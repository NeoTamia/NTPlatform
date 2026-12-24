/**
 * The playground host: the plugin manager, the HTTP layer and the plugins, wired together. Nothing
 * here listens or reads the environment, so tests build the same host as `index.ts`.
 *
 * @module
 */
import { PluginManager } from "@neotamia/ntplatform-core";
import {
  RequestAbilities,
  createHttpApp,
  log as defaultLog,
  makePluginRoutes,
  type Log,
} from "@neotamia/ntplatform-http";
import examplePlugin from "@neotamia/ntplatform-plugin-example";
import type { PluginDefinition } from "@neotamia/ntplatform-sdk";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { Context, Duration, Effect, Layer, ManagedRuntime } from "effect";

export interface HostOptions {
  readonly corsOrigins: readonly (string | RegExp)[];
  /** Bearer token of the admin API; see `RequestAbilities.bearerToken`. */
  readonly adminToken: string | undefined;
  readonly isReady?: () => Promise<boolean>;
  /** Plugins registered and enabled at boot. Defaults to the example plugin. */
  readonly plugins?: readonly PluginDefinition[];
  /** How long a plugin's `enable` may run. Defaults to 10 seconds. */
  readonly enableTimeout?: Duration.Input;
  /** How long a plugin's release may run before the manager moves on. Defaults to 10 seconds. */
  readonly disableTimeout?: Duration.Input;
  /** How long an enable waits for the plugin's migrations. Defaults to 5 minutes, like the core. */
  readonly migrationTimeout?: Duration.Input;
  /** How long a disabled plugin's in-flight requests get to finish. Defaults to 5 seconds. */
  readonly drainTimeout?: Duration.Input;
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
  const plugins = options.plugins ?? [examplePlugin];
  const timeouts: LifecycleTimeouts = {
    enableTimeout: options.enableTimeout ?? "10 seconds",
    disableTimeout: options.disableTimeout ?? "10 seconds",
    migrationTimeout: options.migrationTimeout ?? "5 minutes",
  };
  const routes = makePluginRoutes(options.drainTimeout === undefined ? {} : { drainTimeout: options.drainTimeout });
  const runtime = ManagedRuntime.make(
    Layer.merge(
      PluginManager.layer({ services: Context.make(Http, routes.http), ...timeouts }),
      RequestAbilities.bearerToken(options.adminToken)
    )
  );
  // Registration only fails on a duplicate id or service, which is a wiring bug: let it throw.
  await runtime.runPromise(
    PluginManager.use(manager =>
      Effect.forEach(plugins, plugin => manager.register(plugin), { discard: true }).pipe(
        Effect.andThen(manager.enableAll)
      )
    )
  );
  const app = createHttpApp({
    runtime,
    routes,
    corsOrigins: options.corsOrigins,
    ...(options.isReady ? { isReady: options.isReady } : {}),
    log: options.log ?? defaultLog,
  });
  return {
    app,
    runtime,
    idleTimeout: idleTimeoutSeconds(plugins.length, timeouts),
    /**
     * Stops the listener and every plugin together, then the runtime. The listener waits for open
     * connections, and only stopping the plugins ends their requests and cuts their streams: one
     * after the other, an open SSE stream would hold the listener until the shutdown deadline.
     * The runtime goes last: disposing it interrupts the request fibers, which would answer 500.
     */
    async stop(): Promise<void> {
      await Promise.all([app.stop(), runtime.runPromise(PluginManager.use(manager => manager.disableAll))]);
      await runtime.dispose();
    },
  };
}

export type Host = Awaited<ReturnType<typeof createHost>>;
