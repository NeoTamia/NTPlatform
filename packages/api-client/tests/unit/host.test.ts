import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PluginManager } from "@neotamia/ntplatform-core";
import { RequestAbilities, createHttpApp, makePluginRoutes } from "@neotamia/ntplatform-http";
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { Context, Effect, Layer, ManagedRuntime } from "effect";
import { createHostClient } from "../../src";

// The real host app on a Bun listener: the paths Eden builds must be the routes it serves.
const token = "api-client-test-token";
const routes = makePluginRoutes();
const runtime = ManagedRuntime.make(
  Layer.merge(
    PluginManager.layer({
      logger: () => ({ info: () => {}, warn: () => {}, error: () => {} }),
      services: Context.make(Http, routes.http),
    }),
    RequestAbilities.bearerToken(token)
  )
);
const app = createHttpApp({ runtime, routes, log: () => {} });

const greeter = definePlugin({
  id: "greeter",
  name: "Greeter",
  requires: [Http],
  enable: Effect.flatMap(Http, http =>
    Effect.gen(function* () {
      yield* http.mount(1, async () => Response.json({ version: 1 }), {
        deprecated: { since: new Date("2026-06-01T00:00:00Z"), sunset: new Date("2999-03-01T00:00:00Z") },
      });
      return yield* http.mount(2, async () => Response.json({ version: 2 }));
    })
  ),
});

beforeAll(async () => {
  await runtime.runPromise(PluginManager.use(manager => manager.register(greeter)));
  // Elysia 2 compiles routes asynchronously and calls back once the server listens.
  await new Promise<void>(resolve => app.listen({ hostname: "127.0.0.1", port: 0 }, () => resolve()));
});
afterAll(async () => {
  await app.stop();
  await runtime.dispose();
});

const client = () =>
  createHostClient(`http://127.0.0.1:${app.server?.port}`, { headers: { authorization: `Bearer ${token}` } });

describe("host client on the real host app", () => {
  test("reaches health and readiness", async () => {
    expect((await client().health.get()).data).toEqual({ status: "ok" });
    expect((await client().ready.get()).data).toEqual({ status: "ready" });
  });

  test("lists, enables, reads and disables a plugin", async () => {
    const plugins = client().api.v1.plugins;
    expect((await plugins.get()).data).toEqual([{ id: "greeter", name: "Greeter", state: "registered" }]);

    const enabled = await plugins({ id: "greeter" }).enable.post();
    expect(enabled.error).toBeNull();
    expect(enabled.data).toEqual({
      id: "greeter",
      name: "Greeter",
      state: "enabled",
      versions: [
        { version: 1, deprecated: { since: "2026-06-01T00:00:00.000Z", sunset: "2999-03-01T00:00:00.000Z" } },
        { version: 2 },
      ],
    });
    expect((await plugins({ id: "greeter" }).get()).data?.state).toBe("enabled");
    expect((await plugins({ id: "greeter" }).disable.post()).data?.state).toBe("disabled");
  });

  test("returns the host's problem documents", async () => {
    const unknown = await client().api.v1.plugins({ id: "nope" }).get();
    expect(unknown.status).toBe(404);
    expect(unknown.error?.value).toMatchObject({ code: "UNKNOWN_PLUGIN" });

    const anonymous = await createHostClient(`http://127.0.0.1:${app.server?.port}`).api.v1.plugins.get();
    expect(anonymous.status).toBe(403);
    expect(anonymous.error?.value).toMatchObject({ code: "FORBIDDEN" });
  });
});
