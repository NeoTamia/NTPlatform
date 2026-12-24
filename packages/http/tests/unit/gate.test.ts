import { describe, expect, test } from "bun:test";
import { PluginManager } from "@neotamia/ntplatform-core";
import { definePlugin, type PluginDefinition } from "@neotamia/ntplatform-sdk";
import { Context, Deferred, Effect, Schema } from "effect";
import { Elysia } from "elysia";
import { problemErrors } from "@/errors";
import { standard } from "@/plugin";
import { Http, type MountOptions } from "@/routes";
import { makeHost, problemOf } from "./support";

/** A plugin that serves a small Elysia app for each of `versions`. */
function servingPlugin(id: string, versions: readonly [number, MountOptions?][] = [[1]]): PluginDefinition {
  return definePlugin({
    id,
    name: id,
    requires: [Http],
    enable: Effect.gen(function* () {
      const http = yield* Http;
      for (const [version, options] of versions) {
        const api = new Elysia()
          .use(problemErrors())
          .get("/hello", ({ query, request }) => ({
            version,
            query,
            path: new URL(request.url).pathname,
            requestId: request.headers.get("x-request-id"),
          }))
          .post("/echo", { body: standard(Schema.Struct({ text: Schema.String })) }, ({ body }) => body)
          .get("/boom", () => {
            throw new Error("secret connection string");
          });
        yield* http.mount(version, request => api.handle(request), options);
      }
    }),
  });
}

async function expectGate(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await problemOf(response)).toMatchObject({ status, code });
}

describe("plugin gate", () => {
  test("404 UNKNOWN_PLUGIN for a plugin that is not registered", async () => {
    const { request } = makeHost();
    await expectGate(await request("/api/plugins/nope/v1/hello"), 404, "UNKNOWN_PLUGIN");
  });

  test("404 PLUGIN_DISABLED while registered or disabled", async () => {
    const { request, manager } = makeHost();
    await manager(m => m.register(servingPlugin("demo")));
    await expectGate(await request("/api/plugins/demo/v1/hello"), 404, "PLUGIN_DISABLED");
    await manager(m => m.enable("demo"));
    await manager(m => m.disable("demo"));
    await expectGate(await request("/api/plugins/demo/v1/hello"), 404, "PLUGIN_DISABLED");
  });

  test("503 PLUGIN_WAITING, listing the missing services, until a provider comes", async () => {
    class Greeter extends Context.Service<Greeter, { readonly hello: string }>()("test/Greeter") {}
    const consumer = definePlugin({
      id: "consumer",
      name: "Consumer",
      requires: [Greeter, Http],
      enable: Effect.gen(function* () {
        const { hello } = yield* Greeter;
        yield* (yield* Http).mount(1, () => Response.json({ hello }));
      }),
    });
    const { request, manager } = makeHost();
    await manager(m => m.register(consumer));
    expect(await manager(m => m.enable("consumer"))).toMatchObject({ state: "waiting", waitingFor: ["test/Greeter"] });
    const response = await request("/api/plugins/consumer/v1/");
    expect(response.headers.get("retry-after")).toBeNull();
    await expectGate(response.clone(), 503, "PLUGIN_WAITING");
    expect(await response.json()).toMatchObject({ title: "Plugin waiting", detail: 'Waiting for "test/Greeter"' });

    const provider = definePlugin({
      id: "provider",
      name: "Provider",
      provides: [Greeter],
      enable: Effect.succeed(Context.make(Greeter, { hello: "world" })),
    });
    await manager(m => m.register(provider));
    await manager(m => m.enable("provider"));
    const served = await request("/api/plugins/consumer/v1/");
    expect(await served.json()).toEqual({ hello: "world" });
  });

  test("503 PLUGIN_STARTING with Retry-After while enabling", async () => {
    const { request, manager, runtime } = makeHost();
    const started = Effect.runSync(Deferred.make<void>());
    const release = Effect.runSync(Deferred.make<void>());
    const enable = Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(release));
    await manager(m => m.register(definePlugin({ id: "slow", name: "Slow", enable })));
    const enabling = runtime.runPromise(PluginManager.use(m => m.enable("slow")));
    await Effect.runPromise(Deferred.await(started));
    const response = await request("/api/plugins/slow/v1/hello");
    expect(response.headers.get("retry-after")).toBe("5");
    await expectGate(response, 503, "PLUGIN_STARTING");
    Effect.runSync(Deferred.succeed(release, undefined));
    expect((await enabling).state).toBe("enabled");
  });

  test("503 PLUGIN_FAILED without the reason", async () => {
    const { request, manager } = makeHost();
    await manager(m =>
      m.register(definePlugin({ id: "broken", name: "Broken", enable: Effect.fail(new Error("secret dsn")) }))
    );
    await manager(m => m.enable("broken"));
    const response = await request("/api/plugins/broken/v1/hello");
    expect(response.headers.get("retry-after")).toBeNull();
    await expectGate(response.clone(), 503, "PLUGIN_FAILED");
    expect(await response.text()).not.toContain("secret");
  });

  test("404 UNKNOWN_API_VERSION for a version the plugin did not mount", async () => {
    const { request, manager } = makeHost();
    await manager(m => m.register(servingPlugin("demo")));
    await manager(m => m.enable("demo"));
    await expectGate(await request("/api/plugins/demo/v2/hello"), 404, "UNKNOWN_API_VERSION");
    await expectGate(await request("/api/plugins/demo/latest/hello"), 404, "UNKNOWN_API_VERSION");
  });
});

describe("plugin routes", () => {
  test("forward the request without the prefix, with the host's request id", async () => {
    const { request, manager } = makeHost();
    await manager(m => m.register(servingPlugin("demo")));
    await manager(m => m.enable("demo"));
    const response = await request("/api/plugins/demo/v1/hello?name=ada", { headers: { "x-request-id": "forged" } });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBeNull();
    const requestId = response.headers.get("x-request-id");
    expect(requestId).not.toBe("forged");
    expect(await response.json()).toEqual({ version: 1, query: { name: "ada" }, path: "/hello", requestId });

    const echo = await request("/api/plugins/demo/v1/echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "hi" }),
    });
    expect(await echo.json()).toEqual({ text: "hi" });
  });

  test("come and go with the plugin, without restarting the app", async () => {
    const { request, manager } = makeHost();
    await manager(m => m.register(servingPlugin("demo")));
    await manager(m => m.enable("demo"));
    expect((await request("/api/plugins/demo/v1/hello")).status).toBe(200);
    await manager(m => m.disable("demo"));
    expect((await request("/api/plugins/demo/v1/hello")).status).toBe(404);
    await manager(m => m.enable("demo"));
    expect((await request("/api/plugins/demo/v1/hello")).status).toBe(200);
    await manager(m => m.unregister("demo"));
    await expectGate(await request("/api/plugins/demo/v1/hello"), 404, "UNKNOWN_PLUGIN");

    await manager(m => m.register(servingPlugin("late", [[1], [2]])));
    await manager(m => m.enable("late"));
    expect(await (await request("/api/plugins/late/v2/hello")).json()).toMatchObject({ version: 2 });
  });

  test("a plugin app answers its own errors with problems that leak nothing", async () => {
    const { request, manager } = makeHost();
    await manager(m => m.register(servingPlugin("demo")));
    await manager(m => m.enable("demo"));
    const invalid = await request("/api/plugins/demo/v1/echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: 42, secret: "do not echo" }),
    });
    expect(invalid.status).toBe(422);
    const validation = await problemOf(invalid);
    expect(validation).toMatchObject({ code: "VALIDATION_ERROR", type: "validation-error", on: "body" });
    expect(JSON.stringify(validation)).not.toContain("do not echo");

    const unparsable = await request("/api/plugins/demo/v1/echo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{",
    });
    expect(await problemOf(unparsable)).toMatchObject({ status: 400, code: "PARSE_ERROR" });
    expect(await problemOf(await request("/api/plugins/demo/v1/nope"))).toMatchObject({ code: "NOT_FOUND" });

    const boom = await request("/api/plugins/demo/v1/boom");
    expect(boom.status).toBe(500);
    const body = await problemOf(boom);
    expect(body).toMatchObject({ code: "INTERNAL_ERROR" });
    expect(JSON.stringify(body)).not.toContain("secret");
  });

  test("mark a deprecated version with Deprecation, Sunset and Link", async () => {
    const since = new Date("2026-06-01T00:00:00Z");
    const sunset = new Date("2027-01-01T00:00:00Z");
    const { request, manager } = makeHost();
    await manager(m =>
      m.register(servingPlugin("demo", [[1, { deprecated: { since, sunset, link: "https://example.com/v2" } }], [2]]))
    );
    await manager(m => m.enable("demo"));
    const old = await request("/api/plugins/demo/v1/hello");
    expect(old.status).toBe(200);
    expect(old.headers.get("deprecation")).toBe(`@${since.getTime() / 1000}`);
    expect(old.headers.get("sunset")).toBe("Fri, 01 Jan 2027 00:00:00 GMT");
    expect(old.headers.get("link")).toBe('<https://example.com/v2>; rel="deprecation"');
    const current = await request("/api/plugins/demo/v2/hello");
    expect(current.headers.get("deprecation")).toBeNull();
    expect(current.headers.get("sunset")).toBeNull();
  });

  test("a plugin cannot mount the same version twice", async () => {
    const { manager } = makeHost();
    await manager(m => m.register(servingPlugin("demo", [[1], [1]])));
    const status = await manager(m => m.enable("demo"));
    expect(status).toMatchObject({
      state: "failed",
      failure: { reason: "error", message: '"demo" already mounted v1' },
    });
  });

  test("a throwing handler answers a generic 500", async () => {
    const { request, manager } = makeHost();
    await manager(m =>
      m.register(
        definePlugin({
          id: "demo",
          name: "Demo",
          requires: [Http],
          enable: Effect.flatMap(Http, http =>
            http.mount(1, () => {
              throw new Error("secret connection string");
            })
          ),
        })
      )
    );
    await manager(m => m.enable("demo"));
    const response = await request("/api/plugins/demo/v1/anything");
    expect(response.status).toBe(500);
    const body = await problemOf(response);
    expect(body).toMatchObject({ code: "INTERNAL_ERROR", title: "Internal error" });
    expect(JSON.stringify(body)).not.toContain("secret");
  });
});
