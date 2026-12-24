import { expect } from "bun:test";
import { PluginManager } from "@neotamia/ntplatform-core";
import { Context, Effect, Layer, ManagedRuntime } from "effect";
import { RequestAbilities } from "@/abilities";
import { createHttpApp } from "@/app";
import { Http, makePluginRoutes } from "@/routes";

export const token = "test-admin-token";
export const admin = { authorization: `Bearer ${token}` };

/** A host with no plugin yet: register them through `run`. */
export function makeHost(abilities: Layer.Layer<RequestAbilities> = RequestAbilities.bearerToken(token)) {
  const routes = makePluginRoutes();
  const runtime = ManagedRuntime.make(
    Layer.merge(
      PluginManager.layer({
        services: Context.make(Http, routes.http),
        logger: () => ({ info: () => {}, warn: () => {}, error: () => {} }),
      }),
      abilities
    )
  );
  const app = createHttpApp({ runtime, routes, log: () => {} });
  const run = <A, E>(effect: Effect.Effect<A, E, PluginManager>) => runtime.runPromise(effect);
  const manager = <A, E>(f: (manager: PluginManager["Service"]) => Effect.Effect<A, E>) => run(PluginManager.use(f));
  const request = (path: string, init: RequestInit = {}) => app.handle(new Request(`http://localhost${path}`, init));
  return { app, runtime, routes, manager, request };
}

export async function problemOf(response: Response) {
  expect(response.headers.get("content-type")).toStartWith("application/problem+json");
  const body = (await response.json()) as Record<string, unknown>;
  expect(body.requestId).toBe(response.headers.get("x-request-id") ?? "missing");
  return body;
}
