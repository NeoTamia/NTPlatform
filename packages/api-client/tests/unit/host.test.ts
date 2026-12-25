import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PluginManager } from "@neotamia/ntplatform-core";
import { ImportFailed, NotAllowed } from "@neotamia/ntplatform-core/discovery";
import {
  RequestAbilities,
  createHttpApp,
  describeLoadFailures,
  describeReloadFailure,
  makePluginRoutes,
} from "@neotamia/ntplatform-http";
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
const directory = "/srv/plugins";
const app = createHttpApp({
  runtime,
  routes,
  log: () => {},
  loadFailures: Effect.sync(() =>
    describeLoadFailures(
      [
        {
          path: `${directory}/stranger`,
          error: new NotAllowed({ id: "stranger", path: `${directory}/stranger` }),
          since: new Date("2026-12-01T10:00:00Z"),
        },
      ],
      { directory }
    )
  ),
  // The loader's upgrade, as the API host wires it: `greeter` reloads, any other id fails to import.
  reloadPlugin: id =>
    id === "greeter"
      ? Effect.succeed({ id, name: "Greeter", state: "enabled" as const })
      : Effect.fail(
          describeReloadFailure(
            new ImportFailed({ path: `${directory}/${id}/src/plugin.ts`, cause: new Error("x") }),
            `${directory}/${id}`,
            { directory }
          )
        ),
});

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

  test("lists the packages the loader could not load", async () => {
    const failures = await client().api.v1["plugin-load-failures"].get();
    expect(failures.error).toBeNull();
    expect(failures.data).toEqual([
      {
        source: "directory",
        package: "stranger",
        pluginId: "stranger",
        error: "NotAllowed",
        installed: false,
        message: 'Plugin "stranger" is not on the allowlist: its code was not run',
        since: "2026-12-01T10:00:00.000Z",
      },
    ]);
    // Eden types the answer from the host's route: an untyped body would not compile here.
    const since: string | undefined = failures.data?.[0]?.since;
    expect(since).toBe("2026-12-01T10:00:00.000Z");

    const anonymous = await createHostClient(`http://127.0.0.1:${app.server?.port}`).api.v1[
      "plugin-load-failures"
    ].get();
    expect(anonymous.status).toBe(403);
    expect(anonymous.error?.value).toMatchObject({ code: "FORBIDDEN" });
  });

  test("reloads a plugin, or says why it did not, typed from the host's route", async () => {
    const reloaded = await client().api.v1.plugins({ id: "greeter" }).reload.post();
    expect(reloaded.error).toBeNull();
    const state: string | undefined = reloaded.data?.state;
    expect(state).toBeDefined();
    expect(reloaded.data?.id).toBe("greeter");

    await runtime.runPromise(
      PluginManager.use(manager => manager.register(definePlugin({ id: "other", name: "Other" })))
    );
    const failed = await client().api.v1.plugins({ id: "other" }).reload.post();
    expect(failed.status).toBe(409);
    expect(failed.error?.value).toMatchObject({ code: "PLUGIN_RELOAD_FAILED", loadError: "ImportFailed" });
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
