import { describe, expect, test } from "bun:test";
import { createPlatformAbility } from "@neotamia/ntplatform-contracts";
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Effect, Layer } from "effect";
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
      failure: { reason: "error", message: "no database" },
    });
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
    const host = makeHost(abilities);
    await host.manager(manager => Effect.forEach([example, other], plugin => manager.register(plugin)));
    const list = await host.request("/api/v1/plugins");
    expect(await list.json()).toEqual([{ id: "example", name: "Example", state: "registered" }]);
    expect((await host.request("/api/v1/plugins/other")).status).toBe(403);
    expect((await host.request("/api/v1/plugins/example/enable", { method: "POST" })).status).toBe(200);
    expect((await host.request("/api/v1/plugins/other/enable", { method: "POST" })).status).toBe(403);
    expect((await host.request("/api/v1/plugins/example/disable", { method: "POST" })).status).toBe(403);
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
