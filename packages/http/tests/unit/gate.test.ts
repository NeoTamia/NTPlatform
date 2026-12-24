import { describe, expect, test } from "bun:test";
import { PluginManager } from "@neotamia/ntplatform-core";
import { definePlugin, type PluginDefinition } from "@neotamia/ntplatform-sdk";
import { Http, problemErrors, standard, type Handler, type MountOptions } from "@neotamia/ntplatform-sdk/http";
import { Context, Deferred, Effect, Schema } from "effect";
import { Elysia } from "elysia";
import { admin, makeHost, problemOf } from "./support";

/** A plugin that mounts `handler` (given the plugin's `Http`) for each of `versions`. */
function plugin(
  id: string,
  handler: (http: Http["Service"], version: number) => Handler,
  versions: readonly [number, MountOptions?][] = [[1]]
): PluginDefinition {
  return definePlugin({
    id,
    name: id,
    requires: [Http],
    enable: Effect.gen(function* () {
      const http = yield* Http;
      for (const [version, options] of versions) yield* http.mount(version, handler(http, version), options);
    }),
  });
}

/** Echoes what the plugin received. */
const echo =
  (http: Http["Service"], version: number): Handler =>
  async request => {
    const context = http.context(request);
    return Response.json({
      version,
      method: request.method,
      url: request.url,
      requestId: request.headers.get("x-request-id"),
      authorization: request.headers.get("authorization"),
      cookie: request.headers.get("cookie"),
      context: context && { requestId: context.requestId, canEnable: context.ability.can("enable", "Plugin") },
      body: request.body ? await request.text() : null,
    });
  };

/** Logs through the request context. */
const logged =
  (http: Http["Service"]): Handler =>
  request => {
    http.context(request)?.log.info("handled", { path: new URL(request.url).pathname });
    return new Response("ok");
  };

/** Answers with two cookies and CORS headers the host must drop. */
const cookies: Handler = request =>
  new Response(request.method === "HEAD" ? null : "body", {
    headers: [
      ["set-cookie", "a=1"],
      ["set-cookie", "b=2"],
      ["access-control-allow-origin", "*"],
      ["access-control-allow-credentials", "true"],
      ["x-method", request.method],
    ],
  });

/** Upper-cases the request body as it streams. */
const upper: Handler = request =>
  new Response(
    request.body
      ?.pipeThrough(new TextDecoderStream())
      .pipeThrough(
        new TransformStream<string, string>({
          transform: (chunk, controller) => controller.enqueue(chunk.toUpperCase()),
        })
      )
      .pipeThrough(new TextEncoderStream())
  );

/** A plugin Elysia app with validation and a failing route. */
const elysiaApp = () => {
  const api = new Elysia()
    .use(problemErrors())
    .post("/echo", { body: standard(Schema.Struct({ text: Schema.String })) }, ({ body }) => body)
    .get("/boom", () => {
      throw new Error("secret connection string");
    });
  return (request: Request) => api.handle(request);
};

/** An event stream that never ends on its own. */
const eventStream: Handler = () =>
  new Response(
    new ReadableStream<Uint8Array>({
      start: controller => controller.enqueue(new TextEncoder().encode("data: hello\n\n")),
    }),
    { headers: { "content-type": "text/event-stream" } }
  );

async function enabled(...plugins: PluginDefinition[]) {
  const host = makeHost();
  await host.manager(m =>
    Effect.forEach(plugins, definition => Effect.andThen(m.register(definition), m.enable(definition.id)))
  );
  return host;
}

async function expectGate(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const body = await problemOf(response);
  expect(body).toMatchObject({ status, code });
  return body;
}

describe("plugin gate", () => {
  test("404 UNKNOWN_PLUGIN for an id that is not registered, or encoded", async () => {
    const { request } = await enabled(plugin("demo", echo));
    await expectGate(await request("/api/plugins/nope/v1/hello"), 404, "UNKNOWN_PLUGIN");
    // `%6F` is `o`: the gate compares the raw path, so this is not an alias of `demo`.
    await expectGate(await request("/api/plugins/dem%6F/v1/hello"), 404, "UNKNOWN_PLUGIN");
  });

  test("404 PLUGIN_DISABLED while registered or disabled", async () => {
    const { request, manager } = makeHost();
    await manager(m => m.register(plugin("demo", echo)));
    await expectGate(await request("/api/plugins/demo/v1/hello"), 404, "PLUGIN_DISABLED");
    await manager(m => m.enable("demo"));
    await manager(m => m.disable("demo"));
    await expectGate(await request("/api/plugins/demo/v1/hello"), 404, "PLUGIN_DISABLED");
  });

  test("503 PLUGIN_WAITING, without naming the services, until a provider comes", async () => {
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
    const body = await expectGate(response, 503, "PLUGIN_WAITING");
    expect(body).toEqual({
      type: "plugin-waiting",
      code: "PLUGIN_WAITING",
      title: "Plugin waiting",
      status: 503,
      requestId: body.requestId,
    });

    const provider = definePlugin({
      id: "provider",
      name: "Provider",
      provides: [Greeter],
      enable: Effect.succeed(Context.make(Greeter, { hello: "world" })),
    });
    await manager(m => m.register(provider));
    await manager(m => m.enable("provider"));
    expect(await (await request("/api/plugins/consumer/v1/")).json()).toEqual({ hello: "world" });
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

  test("503 PLUGIN_STARTING with Retry-After while migrating", async () => {
    const started = Promise.withResolvers<void>();
    const release = Effect.runSync(Deferred.make<void>());
    const host = makeHost({
      migrator: {
        migrate: () => Effect.andThen(Effect.sync(started.resolve), Deferred.await(release)),
      },
    });
    const migrated = definePlugin({ id: "migrated", name: "Migrated", migrations: import.meta.dir });
    await host.manager(m => m.register(migrated));
    const enabling = host.runtime.runPromise(PluginManager.use(m => m.enable("migrated")));
    await started.promise;
    expect((await host.manager(m => m.status("migrated"))).state).toBe("migrating");
    const response = await host.request("/api/plugins/migrated/v1/hello");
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
    const body = await expectGate(response, 503, "PLUGIN_FAILED");
    expect(JSON.stringify(body)).not.toContain("secret");
  });

  test("404 UNKNOWN_API_VERSION lists the versions the plugin mounted", async () => {
    const { request } = await enabled(plugin("demo", echo, [[2], [1]]));
    const paths = ["/api/plugins/demo/v3/hello", "/api/plugins/demo/latest/hello", "/api/plugins/demo/v01/x"];
    const responses = await Promise.all(paths.map(path => request(path)));
    const bodies = await Promise.all(responses.map(response => expectGate(response, 404, "UNKNOWN_API_VERSION")));
    for (const body of bodies) expect(body.availableVersions).toEqual([1, 2]);
  });

  test("410 API_VERSION_SUNSET after the sunset date", async () => {
    const sunset = new Date("2027-01-01T00:00:00Z");
    const host = makeHost({ now: () => new Date("2027-01-01T00:00:01Z") });
    await host.manager(m =>
      m.register(plugin("demo", echo, [[1, { deprecated: { since: new Date(0), sunset } }], [2]]))
    );
    await host.manager(m => m.enable("demo"));
    const gone = await host.request("/api/plugins/demo/v1/hello");
    expect(gone.headers.get("sunset")).toBe("Fri, 01 Jan 2027 00:00:00 GMT");
    await expectGate(gone, 410, "API_VERSION_SUNSET");
    expect((await host.request("/api/plugins/demo/v2/hello")).status).toBe(200);
  });
});

describe("forwarding", () => {
  test("strips the prefix, keeps the query and gives the host's request id and context", async () => {
    const { request } = await enabled(plugin("demo", echo));
    const response = await request("/api/plugins/demo/v1/hello?name=ada", {
      headers: { "x-request-id": "forged", ...admin, cookie: "session=secret" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBeNull();
    const requestId = response.headers.get("x-request-id");
    expect(requestId).not.toBe("forged");
    expect(await response.json()).toEqual({
      version: 1,
      method: "GET",
      url: "http://localhost/hello?name=ada",
      requestId,
      // Credentials stay with the host; the ability tells the plugin what the caller may do.
      authorization: null,
      cookie: null,
      context: { requestId, canEnable: true },
      body: null,
    });
  });

  test("forwards credentials only to a mount that asks for them", async () => {
    const { request } = await enabled(plugin("demo", echo, [[1, { forwardCredentials: true }]]));
    const response = await request("/api/plugins/demo/v1/hello", { headers: { ...admin, cookie: "a=1" } });
    expect(await response.json()).toMatchObject({ authorization: admin.authorization, cookie: "a=1" });
  });

  test("the context's logger adds the request id to the plugin's lines", async () => {
    const lines: unknown[] = [];
    const host = makeHost({
      manager: {
        logger: id => ({
          info: (message, data) => lines.push({ plugin: id, message, ...data }),
          warn: () => {},
          error: () => {},
        }),
      },
    });
    await host.manager(m => Effect.andThen(m.register(plugin("demo", logged)), m.enable("demo")));
    const response = await host.request("/api/plugins/demo/v1/x");
    expect(lines).toContainEqual({
      plugin: "demo",
      message: "handled",
      path: "/x",
      requestId: response.headers.get("x-request-id"),
    });
  });

  test("a request the host did not forward has no context", async () => {
    const { routes } = makeHost();
    expect(routes.http.context(new Request("http://localhost/hello"))).toBeUndefined();
  });

  test("a path starting with // or \\ cannot change the host", async () => {
    const { request } = await enabled(plugin("demo", echo));
    const paths = ["//evil.example/admin/secret", "/\\evil.example/admin/secret"];
    const responses = await Promise.all(paths.map(path => request(`/api/plugins/demo/v1${path}`)));
    const bodies = (await Promise.all(responses.map(response => response.json()))) as { url: string }[];
    for (const { url } of bodies) {
      expect(new URL(url).host).toBe("localhost");
      expect(new URL(url).pathname).toBe("//evil.example/admin/secret");
    }
  });

  test("forwards HEAD and every Set-Cookie, and drops the plugin's CORS headers", async () => {
    const { request } = await enabled(plugin("demo", () => cookies));
    const head = await request("/api/plugins/demo/v1/x", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("x-method")).toBe("HEAD");
    const get = await request("/api/plugins/demo/v1/x");
    expect(get.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(get.headers.get("access-control-allow-origin")).toBeNull();
    expect(get.headers.get("access-control-allow-credentials")).toBeNull();
    expect(await get.text()).toBe("body");
  });

  test("streams request and response bodies", async () => {
    const { request } = await enabled(plugin("demo", () => upper));
    const chunks = ["hello ", "streaming ", "world"];
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.close();
      },
    });
    const response = await request("/api/plugins/demo/v1/upper", { method: "POST", body });
    expect(await response.text()).toBe("HELLO STREAMING WORLD");
  });

  test("a client abort reaches the handler", async () => {
    const aborted = Promise.withResolvers<string>();
    const started = Promise.withResolvers<void>();
    const waits: Handler = request =>
      new Promise<Response>(() => {
        request.signal.addEventListener("abort", () => aborted.resolve("aborted"));
        started.resolve();
      });
    const { request } = await enabled(plugin("demo", () => waits));
    const client = new AbortController();
    const pending = request("/api/plugins/demo/v1/wait", { signal: client.signal }).catch(() => undefined);
    await started.promise;
    client.abort();
    expect(await aborted.promise).toBe("aborted");
    void pending;
  });

  test("routes come and go with the plugin, without restarting the app", async () => {
    const { request, manager } = await enabled(plugin("demo", echo));
    expect((await request("/api/plugins/demo/v1/hello")).status).toBe(200);
    await manager(m => m.disable("demo"));
    expect((await request("/api/plugins/demo/v1/hello")).status).toBe(404);
    await manager(m => m.enable("demo"));
    expect((await request("/api/plugins/demo/v1/hello")).status).toBe(200);
    await manager(m => m.unregister("demo"));
    await expectGate(await request("/api/plugins/demo/v1/hello"), 404, "UNKNOWN_PLUGIN");

    await manager(m => m.register(plugin("late", echo, [[1], [2]])));
    await manager(m => m.enable("late"));
    expect(await (await request("/api/plugins/late/v2/hello")).json()).toMatchObject({ version: 2 });
  });

  test("a deprecated version carries Deprecation, Sunset and Link headers", async () => {
    const since = new Date("2026-06-01T00:00:00Z");
    const sunset = new Date("2099-01-01T00:00:00Z");
    const deprecated = { since, sunset, link: "https://example.com/v2", sunsetLink: "https://example.com/sunset" };
    const { request } = await enabled(plugin("demo", echo, [[1, { deprecated }], [3], [2]]));
    const old = await request("/api/plugins/demo/v1/hello?x=1");
    expect(old.status).toBe(200);
    expect(old.headers.get("deprecation")).toBe(`@${since.getTime() / 1000}`);
    expect(old.headers.get("sunset")).toBe("Thu, 01 Jan 2099 00:00:00 GMT");
    expect(old.headers.get("link")).toBe(
      '<https://example.com/v2>; rel="deprecation", <https://example.com/sunset>; rel="sunset", ' +
        '</api/plugins/demo/v2/hello>; rel="successor-version"'
    );
    const current = await request("/api/plugins/demo/v2/hello");
    expect(current.headers.get("deprecation")).toBeNull();
    expect(current.headers.get("link")).toBeNull();
  });

  test("a plugin cannot mount the same version twice in one enable", async () => {
    const { manager } = makeHost();
    await manager(m => m.register(plugin("demo", echo, [[1], [1]])));
    const status = await manager(m => m.enable("demo"));
    expect(status).toMatchObject({
      state: "failed",
      failure: { reason: "error", message: '"demo" already mounted v1' },
    });
  });

  test("a throwing handler answers a generic 500", async () => {
    const { request } = await enabled(
      plugin("demo", () => () => {
        throw new Error("secret connection string");
      })
    );
    const response = await request("/api/plugins/demo/v1/anything");
    expect(response.status).toBe(500);
    const body = await problemOf(response);
    expect(body).toMatchObject({ code: "INTERNAL_ERROR", title: "Internal error" });
    expect(JSON.stringify(body)).not.toContain("secret");
  });

  test("a plugin app answers its own errors with problems that leak nothing", async () => {
    const { request } = await enabled(plugin("demo", elysiaApp));
    const json = { "content-type": "application/json" };
    const invalid = await request("/api/plugins/demo/v1/echo", {
      method: "POST",
      headers: json,
      body: JSON.stringify({ text: 42, secret: "do not echo" }),
    });
    expect(invalid.status).toBe(422);
    const validation = await problemOf(invalid);
    expect(validation).toMatchObject({ code: "VALIDATION_ERROR", type: "validation-error", on: "body" });
    expect(JSON.stringify(validation)).not.toContain("do not echo");

    const unparsable = await request("/api/plugins/demo/v1/echo", { method: "POST", headers: json, body: "{" });
    expect(await problemOf(unparsable)).toMatchObject({ status: 400, code: "PARSE_ERROR" });
    expect(await problemOf(await request("/api/plugins/demo/v1/nope"))).toMatchObject({ code: "NOT_FOUND" });

    const boom = await request("/api/plugins/demo/v1/boom");
    expect(boom.status).toBe(500);
    expect(JSON.stringify(await problemOf(boom))).not.toContain("secret");
  });
});

describe("unmounting", () => {
  test("disable aborts in-flight requests and waits for them", async () => {
    const started = Promise.withResolvers<void>();
    const events: string[] = [];
    const slow: Handler = request =>
      new Promise<Response>(resolve => {
        started.resolve();
        request.signal.addEventListener("abort", () => {
          events.push("aborted");
          // The handler cleans up after the abort, before the release may finish.
          setTimeout(() => {
            events.push("cleaned up");
            resolve(new Response("late"));
          }, 20);
        });
      });
    const { request, manager } = await enabled(plugin("demo", () => slow));
    const pending = request("/api/plugins/demo/v1/slow");
    await started.promise;
    await manager(m => m.disable("demo"));
    events.push("disabled");
    expect(events).toEqual(["aborted", "cleaned up", "disabled"]);
    await pending;
  });

  test("disable stops a stream the plugin keeps open", async () => {
    const { request, manager } = await enabled(plugin("demo", () => eventStream));
    const response = await request("/api/plugins/demo/v1/events");
    const reader = response.body?.getReader();
    expect(new TextDecoder().decode((await reader?.read())?.value)).toBe("data: hello\n\n");
    await manager(m => m.disable("demo"));
    expect((await reader?.read())?.done).toBe(true);
  });

  test("the wait for in-flight requests is bounded", async () => {
    const started = Promise.withResolvers<void>();
    const stuck: Handler = () => {
      started.resolve();
      return new Promise<Response>(() => {});
    };
    const host = makeHost({ routes: { drainTimeout: "30 millis" } });
    await host.manager(m => m.register(plugin("demo", () => stuck)));
    await host.manager(m => m.enable("demo"));
    void host.request("/api/plugins/demo/v1/stuck");
    await started.promise;
    const before = performance.now();
    expect((await host.manager(m => m.disable("demo"))).state).toBe("disabled");
    expect(performance.now() - before).toBeLessThan(1000);
  });

  test("re-enabling while a slow release lingers mounts again, and the old release keeps it", async () => {
    let generation = 0;
    const slowRelease = definePlugin({
      id: "demo",
      name: "Demo",
      requires: [Http],
      enable: Effect.gen(function* () {
        const current = ++generation;
        yield* (yield* Http).mount(1, () => Response.json({ generation: current }));
        // Added after the mount, so it runs first and holds the mount's release back.
        yield* Effect.addFinalizer(() => Effect.sleep("150 millis"));
      }),
    });
    const host = makeHost({ manager: { disableTimeout: "20 millis" } });
    await host.manager(m => m.register(slowRelease));
    await host.manager(m => m.enable("demo"));
    await host.manager(m => m.disable("demo"));
    expect(await host.manager(m => m.enable("demo"))).toMatchObject({ state: "enabled" });
    expect(await (await host.request("/api/plugins/demo/v1/")).json()).toEqual({ generation: 2 });
    // The first release finishes now; it must not remove the second mount.
    await Bun.sleep(250);
    expect(await (await host.request("/api/plugins/demo/v1/")).json()).toEqual({ generation: 2 });
  });
});
