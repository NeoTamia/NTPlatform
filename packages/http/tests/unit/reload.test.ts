/**
 * `POST /api/v1/plugins/:id/reload`: the loader's `upgrade`, injected by the host, behind the same
 * authorization as `enable`, answered without the plugin's own text.
 */
import { describe, expect, test } from "bun:test";
import { ImportFailed } from "@neotamia/ntplatform-core/discovery";
import { ReplaceFailed, UnknownPlugin, type PluginStatus } from "@neotamia/ntplatform-core";
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { createPlatformAbility } from "@neotamia/ntplatform-sdk/abilities";
import { Effect, Layer } from "effect";
import { RequestAbilities } from "@/abilities";
import { type HttpAppOptions, PluginNotReloadable } from "@/app";
import { describeReloadFailure } from "@/load-failures";
import { admin, makeHost, problemOf, type TestHostOptions } from "./support";

const example = definePlugin({ id: "example", name: "Example" });
const other = definePlugin({ id: "other", name: "Other" });
const secret = "/run/secrets/token-XYZ";
const reload = (
  id: string,
  request: (path: string, init?: RequestInit) => Promise<Response>,
  headers: Record<string, string> = admin
) => request(`/api/v1/plugins/${id}/reload`, { method: "POST", headers });

/** A host with `example` and `other` registered, whose reloads `reloadPlugin` answers. */
async function hostReloading(
  reloadPlugin: HttpAppOptions["reloadPlugin"],
  options: Omit<TestHostOptions, "reloadPlugin"> = {}
) {
  const host = makeHost({ ...options, ...(reloadPlugin === undefined ? {} : { reloadPlugin }) });
  await host.manager(manager => Effect.forEach([example, other], plugin => manager.register(plugin)));
  return host;
}

describe("reloading a plugin", () => {
  test("answers the status of the version it loaded, never cached", async () => {
    const reloaded: string[] = [];
    const { request } = await hostReloading(id =>
      Effect.sync((): PluginStatus => {
        reloaded.push(id);
        return { id, name: "Example 2", state: "enabled" };
      })
    );
    const response = await reload("example", request);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ id: "example", name: "Example 2", state: "enabled" });
    expect(reloaded).toEqual(["example"]);
  });

  test("is a 501 on a host that loads no plugin from packages", async () => {
    const { request } = await hostReloading(undefined);
    const response = await reload("example", request);
    expect(response.status).toBe(501);
    expect(await problemOf(response)).toMatchObject({ code: "RELOAD_UNAVAILABLE", status: 501 });
  });

  test("is a 404 for an unknown plugin, a 409 for one the loader did not install", async () => {
    const { request } = await hostReloading(() => Effect.fail(new PluginNotReloadable()));
    const unknown = await reload("nope", request);
    expect(unknown.status).toBe(404);
    expect(await problemOf(unknown)).toMatchObject({ code: "UNKNOWN_PLUGIN" });
    const registered = await reload("example", request);
    expect(registered.status).toBe(409);
    expect(await problemOf(registered)).toMatchObject({ code: "PLUGIN_NOT_RELOADABLE" });
  });

  test("a reload that fails says so in the host's words, never the plugin's", async () => {
    const cause = new Error(secret);
    cause.name = secret;
    const failures = [
      new ImportFailed({ path: `/srv/plugins/example/src/plugin.ts`, cause }),
      new ReplaceFailed({ id: "example", reason: secret, restored: true, current: "previous", failure: "error" }),
    ];
    let next = 0;
    const { request } = await hostReloading(id =>
      Effect.fail(describeReloadFailure(failures[next++]!, "/srv/plugins/example", { directory: "/srv/plugins" })).pipe(
        Effect.as({ id, name: id, state: "enabled" } satisfies PluginStatus)
      )
    );
    const imported = await reload("example", request);
    expect(imported.status).toBe(409);
    const importBody = await problemOf(imported);
    expect(importBody).toMatchObject({
      code: "PLUGIN_RELOAD_FAILED",
      loadError: "ImportFailed",
      detail: "Cannot import the plugin module (it threw an error)",
    });
    const replaced = await reload("example", request);
    const replaceBody = await problemOf(replaced);
    expect(replaceBody).toMatchObject({
      code: "PLUGIN_RELOAD_FAILED",
      loadError: "ReplaceFailed",
      detail: 'The new version of "example" did not start (its enable failed); the previous version runs again',
    });
    expect(JSON.stringify([importBody, replaceBody])).not.toContain("secrets");
  });

  test("is allowed to whoever may enable the plugin, and only to them", async () => {
    const abilities = Layer.succeed(RequestAbilities, {
      forRequest: () =>
        Effect.succeed(
          createPlatformAbility([
            { action: "read", subject: "Plugin" },
            { action: "enable", subject: "Plugin", conditions: { id: "example" } },
          ])
        ),
    });
    const reloaded: string[] = [];
    const { request } = await hostReloading(
      id =>
        Effect.sync((): PluginStatus => {
          reloaded.push(id);
          return { id, name: id, state: "enabled" };
        }),
      { abilities }
    );
    expect((await reload("example", request, {})).status).toBe(200);
    const denied = await reload("other", request, {});
    expect(denied.status).toBe(403);
    expect(await problemOf(denied)).toMatchObject({ code: "FORBIDDEN" });
    // A caller whose rules depend on the plugin cannot tell an unknown id from a denied one.
    expect((await reload("nope", request, {})).status).toBe(403);
    expect(reloaded).toEqual(["example"]);
  });

  test("a plugin the loader does not know is not reloadable", () => {
    expect(describeReloadFailure(new UnknownPlugin({ id: "example" }), "")).toBeInstanceOf(PluginNotReloadable);
  });

  test("is denied without a token", async () => {
    const { request } = await hostReloading(id => Effect.succeed({ id, name: id, state: "enabled" }));
    const response = await reload("example", request, {});
    expect(response.status).toBe(403);
  });
});
