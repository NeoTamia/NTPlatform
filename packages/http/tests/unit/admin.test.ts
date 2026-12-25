import { describe, expect, test } from "bun:test";
import { createPlatformAbility } from "@neotamia/ntplatform-sdk/abilities";
import { MigrationFailed } from "@neotamia/ntplatform-core";
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Effect, Layer } from "effect";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { RequestAbilities } from "@/abilities";
import { admin, makeHost, problemOf } from "./support";

const example = definePlugin({ id: "example", name: "Example" });
const other = definePlugin({ id: "other", name: "Other" });
const broken = definePlugin({ id: "broken", name: "Broken", enable: Effect.fail(new Error("no database")) });

async function hostWith(...plugins: (typeof example)[]) {
  const host = makeHost();
  await host.manager(manager => Effect.forEach(plugins, plugin => manager.register(plugin)));
  return host;
}

describe("admin API", () => {
  test("lists the plugins", async () => {
    const { request } = await hostWith(example, other);
    const response = await request("/api/v1/plugins", { headers: admin });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { id: "example", name: "Example", state: "registered" },
      { id: "other", name: "Other", state: "registered" },
    ]);
  });

  test("returns one plugin, or 404 UNKNOWN_PLUGIN", async () => {
    const { request } = await hostWith(example);
    const found = await request("/api/v1/plugins/example", { headers: admin });
    expect(await found.json()).toEqual({ id: "example", name: "Example", state: "registered" });
    const missing = await request("/api/v1/plugins/nope", { headers: admin });
    expect(missing.status).toBe(404);
    expect(await problemOf(missing)).toMatchObject({
      type: "unknown-plugin",
      code: "UNKNOWN_PLUGIN",
      title: "Unknown plugin",
      status: 404,
    });
  });

  test("enables and disables a plugin, returning its new status", async () => {
    const { request } = await hostWith(example);
    const enabled = await request("/api/v1/plugins/example/enable", { method: "POST", headers: admin });
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toEqual({ id: "example", name: "Example", state: "enabled" });
    const disabled = await request("/api/v1/plugins/example/disable", { method: "POST", headers: admin });
    expect(await disabled.json()).toEqual({ id: "example", name: "Example", state: "disabled" });
    const missing = await Promise.all(
      ["enable", "disable"].map(action => request(`/api/v1/plugins/nope/${action}`, { method: "POST", headers: admin }))
    );
    for (const response of missing) expect(response.status).toBe(404);
    const bodies = await Promise.all(missing.map(problemOf));
    for (const body of bodies) expect(body).toMatchObject({ code: "UNKNOWN_PLUGIN" });
  });

  test("a failed enable is a 200 with the failed state", async () => {
    const { request } = await hostWith(broken);
    const response = await request("/api/v1/plugins/broken/enable", { method: "POST", headers: admin });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: "broken",
      name: "Broken",
      state: "failed",
      failure: { reason: "error", message: "enable failed (Error)", hostMessage: true, errorType: "Error" },
    });
  });

  test("lists the API versions a plugin mounted, with their deprecation", async () => {
    const since = new Date("2026-06-01T00:00:00Z");
    const sunset = new Date("2099-01-01T00:00:00Z");
    const versioned = definePlugin({
      id: "versioned",
      name: "Versioned",
      requires: [Http],
      enable: Effect.gen(function* () {
        const http = yield* Http;
        yield* http.mount(2, () => new Response("v2"));
        yield* http.mount(1, () => new Response("v1"), {
          deprecated: { since, sunset, link: "https://example.com/migrate" },
        });
      }),
    });
    const { request } = await hostWith(versioned);
    const enabled = await request("/api/v1/plugins/versioned/enable", { method: "POST", headers: admin });
    const expected = {
      id: "versioned",
      name: "Versioned",
      state: "enabled",
      versions: [
        {
          version: 1,
          deprecated: { since: since.toISOString(), sunset: sunset.toISOString(), link: "https://example.com/migrate" },
        },
        { version: 2 },
      ],
    };
    expect(await enabled.json()).toEqual(expected);
    expect(await (await request("/api/v1/plugins/versioned", { headers: admin })).json()).toEqual(expected);
    const disabled = await request("/api/v1/plugins/versioned/disable", { method: "POST", headers: admin });
    expect(await disabled.json()).toEqual({ id: "versioned", name: "Versioned", state: "disabled" });
  });

  test("reports a failed migration with its reason", async () => {
    const host = makeHost({
      migrator: {
        migrate: ({ pluginId }) => Effect.fail(new MigrationFailed({ pluginId, cause: new Error("bad sql") })),
      },
    });
    await host.manager(m =>
      m.register(definePlugin({ id: "migrated", name: "Migrated", migrations: import.meta.dir }))
    );
    const response = await host.request("/api/v1/plugins/migrated/enable", { method: "POST", headers: admin });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ state: "failed", failure: { reason: "migration" } });
  });

  test("answers 403 FORBIDDEN without the token or with a wrong one", async () => {
    const { request, manager } = await hostWith(example);
    const denied: Record<string, string>[] = [
      {},
      { authorization: "Bearer wrong" },
      { authorization: "Basic dGVzdA==" },
    ];
    const routes = [
      ["GET", "/api/v1/plugins"],
      ["GET", "/api/v1/plugins/example"],
      ["POST", "/api/v1/plugins/example/enable"],
      ["POST", "/api/v1/plugins/example/disable"],
      // Denied before the lookup: the caller cannot probe which ids exist.
      ["GET", "/api/v1/plugins/nope"],
    ] as const;
    const responses = await Promise.all(
      denied.flatMap(headers => routes.map(([method, path]) => request(path, { method, headers })))
    );
    for (const response of responses) expect(response.status).toBe(403);
    const bodies = await Promise.all(responses.map(problemOf));
    for (const body of bodies) expect(body).toMatchObject({ type: "forbidden", code: "FORBIDDEN", title: "Forbidden" });
    expect((await manager(m => m.status("example"))).state).toBe("registered");
  });

  test("applies rule conditions to each plugin", async () => {
    const abilities = Layer.succeed(RequestAbilities, {
      forRequest: () =>
        Effect.succeed(
          createPlatformAbility([
            { action: "read", subject: "Plugin" },
            { action: "read", subject: "Plugin", conditions: { id: "other" }, inverted: true },
            { action: "enable", subject: "Plugin", conditions: { id: "example" } },
          ])
        ),
    });
    const host = makeHost({ abilities });
    await host.manager(manager => Effect.forEach([example, other], plugin => manager.register(plugin)));
    const list = await host.request("/api/v1/plugins");
    expect(await list.json()).toEqual([{ id: "example", name: "Example", state: "registered" }]);
    expect((await host.request("/api/v1/plugins/other")).status).toBe(403);
    expect((await host.request("/api/v1/plugins/example/enable", { method: "POST" })).status).toBe(200);
    expect((await host.request("/api/v1/plugins/other/enable", { method: "POST" })).status).toBe(403);
    expect((await host.request("/api/v1/plugins/example/disable", { method: "POST" })).status).toBe(403);
    // Conditional rules only: an unknown id is a 403 too, so ids cannot be probed.
    const unknown = await host.request("/api/v1/plugins/nope/enable", { method: "POST" });
    expect(unknown.status).toBe(403);
    expect(await problemOf(unknown)).toMatchObject({ code: "FORBIDDEN" });
    // `read` allows every plugin but one: an unknown id answers like the denied one, a 403, so the
    // denial does not reveal that `other` exists.
    const [denied, missing] = await Promise.all([
      host.request("/api/v1/plugins/other"),
      host.request("/api/v1/plugins/nope"),
    ]);
    expect([denied.status, missing.status]).toEqual([403, 403]);
    expect([(await problemOf(denied)).code, (await problemOf(missing)).code]).toEqual(["FORBIDDEN", "FORBIDDEN"]);
  });

  test("an unknown id is a 404 for a caller who may act on every plugin", async () => {
    const abilities = Layer.succeed(RequestAbilities, {
      forRequest: () => Effect.succeed(createPlatformAbility([{ action: "read", subject: "Plugin" }])),
    });
    const host = makeHost({ abilities });
    expect((await host.request("/api/v1/plugins/nope")).status).toBe(404);
  });

  test("denies everything without a token, or with an empty one", async () => {
    const hosts = [undefined, ""].map(configured => makeHost({ abilities: RequestAbilities.bearerToken(configured) }));
    const headers: Record<string, string>[] = [{}, { authorization: "Bearer " }, { authorization: "Bearer undefined" }];
    const responses = await Promise.all(
      hosts.flatMap(host => headers.map(header => host.request("/api/v1/plugins", { headers: header })))
    );
    expect(responses.map(response => response.status)).toEqual(Array.from({ length: 6 }, () => 403));
  });
});

describe("host routes", () => {
  test("report liveness and readiness", async () => {
    const { request } = makeHost();
    const health = await request("/health");
    expect(await health.json()).toEqual({ status: "ok" });
    expect(await (await request("/ready")).json()).toEqual({ status: "ready" });
  });

  test("answer RFC 9457 problems for unknown routes", async () => {
    const { request } = makeHost();
    const response = await request("/nope");
    expect(response.status).toBe(404);
    expect(await problemOf(response)).toMatchObject({ type: "not-found", code: "NOT_FOUND", status: 404 });
  });
});

describe("caching", () => {
  test("marks every answer of the admin API no-store, problems included", async () => {
    const { request } = await hostWith(example, broken);
    const answers = await Promise.all([
      request("/api/v1/plugins", { headers: admin }),
      request("/api/v1/plugins/example", { headers: admin }),
      request("/api/v1/plugins/example/enable", { method: "POST", headers: admin }),
      request("/api/v1/plugin-load-failures", { headers: admin }),
      request("/api/v1/plugins/nope", { headers: admin }),
      request("/api/v1/plugins"),
      request("/api/v1/plugin-load-failures"),
      request("/api/v1/nope", { headers: admin }),
      request("/api/v1/plugins/Bad%20Id", { headers: admin }),
    ]);
    expect(answers.map(response => response.status)).toEqual([200, 200, 200, 200, 404, 403, 403, 404, 404]);
    for (const response of answers) expect(response.headers.get("cache-control")).toBe("no-store");
  });

  test("leaves the other host routes and the plugins' own routes alone", async () => {
    const { request } = makeHost();
    const answers = await Promise.all(
      ["/health", "/ready", "/nope", "/api/v1x", "/api/plugins/nope/v1/x"].map(path => request(path))
    );
    expect(answers.map(response => response.headers.get("cache-control"))).toEqual([
      null,
      null,
      null,
      null,
      "no-store",
    ]);
  });
});
