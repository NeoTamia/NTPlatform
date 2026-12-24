/**
 * The playground host: the plugin manager, the HTTP layer and the plugins, wired together. Nothing
 * here listens or reads the environment, so tests build the same host as `index.ts`.
 *
 * @module
 */
import { PluginManager } from "@neotamia/ntplatform-core";
import {
  Http,
  RequestAbilities,
  createHttpApp,
  log as defaultLog,
  makePluginRoutes,
  type Log,
} from "@neotamia/ntplatform-http";
import examplePlugin from "@neotamia/ntplatform-plugin-example";
import type { PluginDefinition } from "@neotamia/ntplatform-sdk";
import { Context, Effect, Layer, ManagedRuntime } from "effect";

export interface HostOptions {
  readonly corsOrigins: readonly (string | RegExp)[];
  /** Bearer token of the admin API; see `RequestAbilities.bearerToken`. */
  readonly adminToken: string | undefined;
  readonly isReady?: () => Promise<boolean>;
  /** Plugins registered and enabled at boot. Defaults to the example plugin. */
  readonly plugins?: readonly PluginDefinition[];
  readonly log?: Log;
}

export async function createHost(options: HostOptions) {
  const routes = makePluginRoutes();
  const runtime = ManagedRuntime.make(
    Layer.merge(
      PluginManager.layer({ services: Context.make(Http, routes.http) }),
      RequestAbilities.bearerToken(options.adminToken)
    )
  );
  // Registration only fails on a duplicate id or service, which is a wiring bug: let it throw.
  await runtime.runPromise(
    PluginManager.use(manager =>
      Effect.forEach(options.plugins ?? [examplePlugin], plugin => manager.register(plugin), { discard: true }).pipe(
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
    /** Stops serving, then disables every plugin. */
    async stop(): Promise<void> {
      await app.stop();
      await runtime.dispose();
    },
  };
}

export type Host = Awaited<ReturnType<typeof createHost>>;
