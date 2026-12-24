import { expect } from "bun:test";
import {
  PluginManager,
  PluginMigrator,
  type PluginManagerOptions,
  type PluginMigratorShape,
} from "@neotamia/ntplatform-core";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { Context, Effect, Layer, ManagedRuntime } from "effect";
import { RequestAbilities } from "@/abilities";
import { createHttpApp, type HttpAppOptions } from "@/app";
import { makePluginRoutes, type PluginRoutesOptions } from "@/routes";

export const token = "test-admin-token";
export const admin = { authorization: `Bearer ${token}` };

export interface TestHostOptions extends Omit<HttpAppOptions, "runtime" | "routes"> {
  readonly abilities?: Layer.Layer<RequestAbilities>;
  readonly routes?: PluginRoutesOptions;
  readonly manager?: Omit<PluginManagerOptions, "services">;
  /** Runs plugins' migrations; without it, a plugin with migrations fails. */
  readonly migrator?: PluginMigratorShape;
}

/** A host with no plugin yet: register them through `manager`. */
export function makeHost({
  abilities,
  routes: routesOptions,
  manager: managerOptions,
  migrator,
  ...app
}: TestHostOptions = {}) {
  const routes = makePluginRoutes(routesOptions);
  const runtime = ManagedRuntime.make(
    Layer.merge(
      PluginManager.layer({
        logger: () => ({ info: () => {}, warn: () => {}, error: () => {} }),
        ...managerOptions,
        services: Context.make(Http, routes.http),
      }).pipe(Layer.provide(migrator ? Layer.succeed(PluginMigrator, migrator) : Layer.empty)),
      abilities ?? RequestAbilities.bearerToken(token)
    )
  );
  const http = createHttpApp({ log: () => {}, ...app, runtime, routes });
  const manager = <A, E>(f: (manager: PluginManager["Service"]) => Effect.Effect<A, E>) =>
    runtime.runPromise(PluginManager.use(f));
  const request = (path: string, init: RequestInit = {}) => http.handle(new Request(`http://localhost${path}`, init));
  return { app: http, runtime, routes, manager, request };
}

export async function problemOf(response: Response) {
  expect(response.headers.get("content-type")).toStartWith("application/problem+json");
  const body = (await response.json()) as Record<string, unknown>;
  expect(body.requestId).toBe(response.headers.get("x-request-id") ?? "missing");
  return body;
}
