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
  readonly log?: Log;
}

/** Bun closes a connection that stays silent longer than this, and accepts at most 255 seconds. */
const maxIdleTimeoutSeconds = 255;

/**
 * Idle timeout of the listener, in seconds. The admin API is synchronous: `POST .../enable` answers
 * once the plugin, and every plugin waiting for its services, has started; an enable also waits
 * for the previous release of the plugin. Each of those steps is bounded, so the worst case is one
 * release and one enable per plugin, plus a margin. Bun's default (10 seconds) would cut it.
 */
export function idleTimeoutSeconds(plugins: number, enableTimeout: Duration.Input, disableTimeout: Duration.Input) {
  const perPlugin = Duration.toSeconds(enableTimeout) + Duration.toSeconds(disableTimeout);
  return Math.min(maxIdleTimeoutSeconds, Math.ceil(perPlugin * Math.max(1, plugins) + 5));
}

export async function createHost(options: HostOptions) {
  const plugins = options.plugins ?? [examplePlugin];
  const enableTimeout = options.enableTimeout ?? "10 seconds";
  const disableTimeout = options.disableTimeout ?? "10 seconds";
  const routes = makePluginRoutes();
  const runtime = ManagedRuntime.make(
    Layer.merge(
      PluginManager.layer({ services: Context.make(Http, routes.http), enableTimeout, disableTimeout }),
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
    idleTimeout: idleTimeoutSeconds(plugins.length, enableTimeout, disableTimeout),
    /** Stops serving, then stops every plugin. */
    async stop(): Promise<void> {
      await app.stop();
      await runtime.dispose();
    },
  };
}

export type Host = Awaited<ReturnType<typeof createHost>>;
