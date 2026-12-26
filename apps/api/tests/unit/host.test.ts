import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MigrationLocked, PluginManager, PluginMigrator } from "@neotamia/ntplatform-core";
import { PluginLoader } from "@neotamia/ntplatform-core/discovery";
import { RequestAbilities } from "@neotamia/ntplatform-http";
import type { PluginDeclaration } from "@neotamia/ntplatform-core";
import { definePlugin, type Logger, type PluginRole } from "@neotamia/ntplatform-sdk";
import { createPlatformAbility } from "@neotamia/ntplatform-sdk/abilities";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { Duration, Effect, Layer } from "effect";
import { createHost, type Host, type HostOptions } from "@/host";

const adminToken = "playground-admin-token";
const admin = { authorization: `Bearer ${adminToken}` };
const silent: Logger = { info() {}, warn() {}, error() {} };
/** The repository's plugins directory, where the example plugin lives. */
const plugins = join(import.meta.dir, "..", "..", "..", "..", "plugins");
let host: Host | undefined;
const temporary: string[] = [];

afterEach(async () => {
  await host?.runtime.dispose();
  host = undefined;
  await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

async function start(options: Partial<HostOptions> = {}) {
  host = await createHost({
    corsOrigins: [],
    adminToken,
    log: () => {},
    discovery: { directory: plugins, allow: { paths: [plugins] }, logger: silent },
    ...options,
  });
  const { app } = host;
  return (path: string, init?: RequestInit) => app.handle(new Request(`http://localhost${path}`, init));
}

const states = async (request: Awaited<ReturnType<typeof start>>) =>
  Object.fromEntries(
    ((await (await request("/api/v1/plugins", { headers: admin })).json()) as { id: string; state: string }[]).map(
      ({ id, state }) => [id, state]
    )
  );

/** Polls `check` until it holds. */
async function eventually(check: () => Promise<boolean>, deadline = Date.now() + 3000): Promise<void> {
  if (await check()) return;
  if (Date.now() > deadline) throw new Error("condition not met in time");
  await Bun.sleep(20);
  return eventually(check, deadline);
}

/**
 * A plugins directory of its own, whose packages resolve `effect` and the SDK from this app, and a
 * package writer. The probe package records in `globalThis[key]` whether it runs.
 */
async function pluginsDirectory() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ntplatform-api-")));
  temporary.push(root);
  await symlink(join(import.meta.dir, "..", "..", "node_modules"), join(root, "node_modules"));
  const directory = join(root, "plugins");
  await mkdir(directory);
  const writeProbe = async (id: string, key: string) => {
    await mkdir(join(directory, id, "src"), { recursive: true });
    await writeFile(
      join(directory, id, "package.json"),
      JSON.stringify({ name: id, version: "1.0.0", ntplatform: { id, plugin: "./src/plugin.ts" } })
    );
    await writeFile(
      join(directory, id, "src", "plugin.ts"),
      `import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Effect } from "effect";
export default definePlugin({
  id: "${id}",
  name: "${id}",
  enable: Effect.asVoid(
    Effect.acquireRelease(
      Effect.sync(() => Reflect.set(globalThis, "${key}", "running")),
      () => Effect.sync(() => Reflect.set(globalThis, "${key}", "released"))
    )
  ),
});
`
    );
  };
  return { root, directory, writeProbe };
}

describe("playground host", () => {
  test("discovers the example plugin in the plugins directory and enables it at boot", async () => {
    const request = await start();
    const response = await request("/api/v1/plugins", { headers: admin });
    expect(await response.json()).toEqual([
      { id: "example", name: "Example", state: "enabled", versions: [{ version: 1 }] },
    ]);
    expect((await request("/api/v1/plugins")).status).toBe(403);
  });

  test("imports no code of a package that the allowlist does not name", async () => {
    const { directory, writeProbe } = await pluginsDirectory();
    await writeProbe("stranger", "hostStranger");
    const request = await start({ discovery: { directory, allow: {}, logger: silent } });
    expect(await states(request)).toEqual({});
    expect(Reflect.get(globalThis, "hostStranger")).toBeUndefined();
    const failures = await host!.runtime.runPromise(PluginLoader.use(loader => loader.failures));
    expect(failures.map(({ path, error }) => [path, error.name])).toEqual([
      [join(directory, "stranger"), "NotAllowed"],
    ]);
  });

  test("serves the packages it could not load to the admin API, without paths or causes", async () => {
    const { root, directory, writeProbe } = await pluginsDirectory();
    await writeProbe("stranger", "hostStranger");
    await mkdir(join(directory, "@acme", "broken"), { recursive: true });
    await writeFile(join(directory, "@acme", "broken", "package.json"), '{ "name": ');
    const request = await start({ discovery: { directory, allow: {}, logger: silent } });

    const response = await request("/api/v1/plugin-load-failures", { headers: admin });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { package: string; since: string }[];
    // Both failed in the same discovery: the order of their dates is the order of the listing.
    expect(body.toSorted((left, right) => left.package.localeCompare(right.package))).toEqual([
      expect.objectContaining({
        source: "directory",
        package: "@acme/broken",
        error: "InvalidManifest",
        installed: false,
        message: "Invalid plugin package: package.json is missing or is not valid JSON",
      }),
      expect.objectContaining({
        source: "directory",
        package: "stranger",
        pluginId: "stranger",
        error: "NotAllowed",
        installed: false,
        message: 'Plugin "stranger" is not on the allowlist: its code was not run',
      }),
    ]);
    for (const { since } of body) expect(Number.isNaN(Date.parse(since))).toBe(false);
    expect(JSON.stringify(body)).not.toContain(root);
    expect((await request("/api/v1/plugin-load-failures")).status).toBe(403);
  });

  test("marks the failure of an installed plugin's new files as installed", async () => {
    const { directory, writeProbe } = await pluginsDirectory();
    await writeProbe("probe", "hostProbe");
    const request = await start({ discovery: { directory, allow: { paths: [directory] }, logger: silent } });
    expect(await states(request)).toEqual({ probe: "enabled" });

    await writeFile(join(directory, "probe", "src", "plugin.ts"), "export default ;");
    const upgraded = await host!.runtime.runPromise(PluginLoader.use(loader => Effect.flip(loader.upgrade("probe"))));
    expect(upgraded.name).toBe("ImportFailed");
    const body = await (await request("/api/v1/plugin-load-failures", { headers: admin })).json();
    expect(body).toEqual([expect.objectContaining({ package: "probe", error: "ImportFailed", installed: true })]);
    expect(await states(request)).toEqual({ probe: "enabled" });
  });

  test("reloads an installed plugin through the admin API after a change outside its package", async () => {
    const { root, directory } = await pluginsDirectory();
    // A module outside the package, which the loader never watches.
    await mkdir(join(root, "shared"));
    await writeFile(join(root, "shared", "word.ts"), `export const word = "one";`);
    await mkdir(join(directory, "reloaded", "src"), { recursive: true });
    await writeFile(
      join(directory, "reloaded", "package.json"),
      JSON.stringify({ name: "reloaded", version: "1.0.0", ntplatform: { id: "reloaded", plugin: "./src/plugin.ts" } })
    );
    const source = `import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Effect } from "effect";
import { word } from "../../../shared/word.ts";
export default definePlugin({ id: "reloaded", name: "reloaded", enable: Effect.asVoid(Effect.sync(() => Reflect.set(globalThis, "hostReloaded", word))) });
`;
    await writeFile(join(directory, "reloaded", "src", "plugin.ts"), source);
    const request = await start({
      discovery: { directory, allow: { paths: [directory] }, logger: silent },
      plugins: [definePlugin({ id: "builtin", name: "Builtin" })],
    });
    expect(Reflect.get(globalThis, "hostReloaded")).toBe("one");
    const reload = (id: string) => request(`/api/v1/plugins/${id}/reload`, { method: "POST", headers: admin });

    await writeFile(join(root, "shared", "word.ts"), `export const word = "two";`);
    const reloaded = await reload("reloaded");
    expect(reloaded.status).toBe(200);
    expect(await reloaded.json()).toMatchObject({ id: "reloaded", state: "enabled" });
    expect(Reflect.get(globalThis, "hostReloaded")).toBe("two");

    await writeFile(join(directory, "reloaded", "src", "plugin.ts"), "export default ;");
    const failed = await reload("reloaded");
    expect(failed.status).toBe(409);
    const body = await failed.json();
    expect(body).toMatchObject({ code: "PLUGIN_RELOAD_FAILED", loadError: "ImportFailed" });
    expect(JSON.stringify(body)).not.toContain(root);
    expect(await states(request)).toMatchObject({ reloaded: "enabled" });

    const builtin = await reload("builtin");
    expect(builtin.status).toBe(409);
    expect(await builtin.json()).toMatchObject({ code: "PLUGIN_NOT_RELOADABLE" });
    expect((await request("/api/v1/plugins/reloaded/reload", { method: "POST" })).status).toBe(403);
  });

  test("serves the example plugin until an admin disables it", async () => {
    const request = await start();
    const created = await request("/api/plugins/example/v1/notes", {
      method: "POST",
      headers: { "content-type": "application/json", ...admin },
      body: JSON.stringify({ text: "hello", ttlSeconds: 60 }),
    });
    expect(created.status).toBe(201);

    await request("/api/v1/plugins/example/disable", { method: "POST", headers: admin });
    const disabled = await request("/api/plugins/example/v1/notes");
    expect(disabled.status).toBe(404);
    expect(await disabled.json()).toMatchObject({ code: "PLUGIN_DISABLED" });

    await request("/api/v1/plugins/example/enable", { method: "POST", headers: admin });
    // Re-enabling builds a new in-memory store.
    expect(await (await request("/api/plugins/example/v1/notes", { headers: admin })).json()).toEqual([]);
  });

  test("starts without its plugins directory, and installs the packages once it appears", async () => {
    const { root, directory, writeProbe } = await pluginsDirectory();
    await rm(directory, { recursive: true });
    const request = await start({
      discovery: { directory, allow: { paths: [root] }, logger: silent, watchRecheck: "20 millis", watch: true },
    });
    expect(await states(request)).toEqual({});
    await mkdir(directory);
    await writeProbe("appeared", "hostAppeared");
    await eventually(async () => (await states(request))["appeared"] === "enabled");
  });

  test("installs a package added to the watched directory while it runs", async () => {
    const { root, directory, writeProbe } = await pluginsDirectory();
    const request = await start({
      discovery: { directory, allow: { paths: [root] }, logger: silent, watchDebounce: "20 millis", watch: true },
    });
    expect(await states(request)).toEqual({});
    await writeProbe("added", "hostAdded");
    await eventually(async () => (await states(request))["added"] === "enabled");
    expect(Reflect.get(globalThis, "hostAdded")).toBe("running");
  });
});

/** Plugins whose migrations another host holds while `locked` is set. Counts the runs per plugin. */
function lockedMigrations() {
  const lock = { locked: true, runs: new Map<string, number>() };
  const migrator = Layer.succeed(PluginMigrator, {
    migrate: ({ pluginId }) =>
      Effect.suspend(() => {
        lock.runs.set(pluginId, (lock.runs.get(pluginId) ?? 0) + 1);
        return lock.locked ? Effect.fail(new MigrationLocked({ pluginId, waited: Duration.millis(1) })) : Effect.void;
      }),
  });
  return { lock, migrator };
}

const migrating = (id: string) => definePlugin({ id, name: id, migrations: `/plugins/${id}/migrations` });

describe("retries", () => {
  test("starts a plugin another host held back once the lock is gone, never one disabled by hand", async () => {
    const { lock, migrator } = lockedMigrations();
    const request = await start({
      discovery: { allow: {}, logger: silent },
      plugins: [migrating("held"), migrating("stopped")],
      migrator,
      retryInterval: "50 millis",
    });
    expect(await states(request)).toEqual({ held: "failed", stopped: "failed" });
    await request("/api/v1/plugins/stopped/disable", { method: "POST", headers: admin });
    lock.locked = false;
    await eventually(async () => (await states(request))["held"] === "enabled");
    // Several retry intervals later, the plugin disabled by hand is still off and never migrated again.
    await Bun.sleep(200);
    expect(await states(request)).toEqual({ held: "enabled", stopped: "disabled" });
    expect(lock.runs.get("stopped")).toBe(1);
  });
});

describe("shutdown", () => {
  test("cancels the migrations of an upgrade the watcher runs, so the watcher stops at once", async () => {
    const { root, directory } = await pluginsDirectory();
    const events: string[] = [];
    const runs: string[] = [];
    const migrator = Layer.succeed(PluginMigrator, {
      migrate: () =>
        Effect.andThen(
          Effect.sync(() => void runs.push("migrating")),
          Effect.never.pipe(Effect.onInterrupt(() => Effect.sync(() => void runs.push("cancelled"))))
        ),
    });
    const writeVersion = async (version: number) => {
      await writeFile(
        join(directory, "upgraded", "package.json"),
        JSON.stringify({
          name: "upgraded",
          version: `${version}.0.0`,
          ntplatform: { id: "upgraded", plugin: "./src/plugin.ts" },
        })
      );
      const migrations = version > 1 ? `, migrations: "/plugins/upgraded/migrations"` : "";
      await writeFile(
        join(directory, "upgraded", "src", "plugin.ts"),
        `import { definePlugin } from "@neotamia/ntplatform-sdk";
export default definePlugin({ id: "upgraded", name: "upgraded v${version}"${migrations} });
`
      );
    };
    await mkdir(join(directory, "upgraded", "src"), { recursive: true });
    await writeVersion(1);
    host = await createHost({
      corsOrigins: [],
      adminToken,
      log: (_level, event) => void events.push(event),
      discovery: { directory, allow: { paths: [root] }, logger: silent, watchDebounce: "20 millis", watch: true },
      migrator,
      stopTimeout: "2 seconds",
    });
    await writeVersion(2);
    await eventually(async () => runs.includes("migrating"));

    const started = performance.now();
    await host.stop();
    host = undefined;
    // `replace` is never interruptible, and holds the loader and the manager: without the halt,
    // the wait for the watcher would run out first.
    expect(performance.now() - started).toBeLessThan(1000);
    expect(events).not.toContain("shutdown.plugin_watcher.timeout");
    expect(runs).toEqual(["migrating", "cancelled"]);
  });

  test("stops the plugins even while an operation of the watcher still runs", async () => {
    const { root, directory, writeProbe } = await pluginsDirectory();
    await writeProbe("found", "hostFound");
    // Its release takes a while: the watcher's uninstall of it is never cut short.
    await mkdir(join(directory, "lingering", "src"), { recursive: true });
    await writeFile(
      join(directory, "lingering", "package.json"),
      JSON.stringify({ name: "lingering", ntplatform: { id: "lingering", plugin: "./src/plugin.ts" } })
    );
    await writeFile(
      join(directory, "lingering", "src", "plugin.ts"),
      `import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Effect } from "effect";
export default definePlugin({
  id: "lingering",
  name: "lingering",
  enable: Effect.addFinalizer(() =>
    Effect.andThen(Effect.sync(() => Reflect.set(globalThis, "hostLingering", "releasing")), Effect.sleep("800 millis"))
  ),
});
`
    );
    const events: string[] = [];
    const stopping = await createHost({
      corsOrigins: [],
      adminToken,
      log: (_level, event) => void events.push(event),
      discovery: { directory, allow: { paths: [root] }, logger: silent, watchDebounce: "20 millis", watch: true },
      stopTimeout: "100 millis",
    });
    await rm(join(directory, "lingering"), { recursive: true });
    await eventually(async () => Reflect.get(globalThis, "hostLingering") === "releasing");
    await stopping.stop();
    expect(events).toContain("shutdown.plugin_watcher.timeout");
    expect(Reflect.get(globalThis, "hostFound")).toBe("released");
  });

  test("stops promptly while a client holds a plugin stream open", async () => {
    const streaming = definePlugin({
      id: "streaming",
      name: "Streaming",
      requires: [Http],
      enable: Effect.flatMap(Http, http =>
        http.mount(
          1,
          () =>
            new Response(
              new ReadableStream<Uint8Array>({
                start: controller => controller.enqueue(new TextEncoder().encode("data: hello\n\n")),
              }),
              { headers: { "content-type": "text/event-stream" } }
            )
        )
      ),
    });
    const stopping = await createHost({ corsOrigins: [], adminToken, plugins: [streaming], log: () => {} });
    await new Promise<void>(resolve => stopping.app.listen({ hostname: "127.0.0.1", port: 0 }, () => resolve()));
    const response = await fetch(`http://127.0.0.1:${stopping.app.server?.port}/api/plugins/streaming/v1/events`);
    const reader = response.body?.getReader();
    expect(new TextDecoder().decode((await reader?.read())?.value)).toBe("data: hello\n\n");
    const before = performance.now();
    const result = await Promise.race([stopping.stop().then(() => "stopped"), Bun.sleep(3000).then(() => "stuck")]);
    expect(result).toBe("stopped");
    expect(performance.now() - before).toBeLessThan(3000);
    await reader?.cancel().catch(() => {});
  });

  test("answers in-flight requests with a 503, not a 500", async () => {
    const started = Promise.withResolvers<void>();
    const stuck = definePlugin({
      id: "stuck",
      name: "Stuck",
      requires: [Http],
      enable: Effect.flatMap(Http, http =>
        http.mount(1, () => {
          started.resolve();
          return new Promise<Response>(() => {});
        })
      ),
    });
    const stopping = await createHost({
      corsOrigins: [],
      adminToken,
      plugins: [stuck],
      drainTimeout: "50 millis",
      log: () => {},
    });
    await new Promise<void>(resolve => stopping.app.listen({ hostname: "127.0.0.1", port: 0 }, () => resolve()));
    const pending = fetch(`http://127.0.0.1:${stopping.app.server?.port}/api/plugins/stuck/v1/x`);
    await started.promise;
    const [response] = await Promise.all([pending, stopping.stop()]);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "PLUGIN_STOPPING" });
  });
});

describe("authentication backend", () => {
  const role: PluginRole = {
    id: "reader",
    name: "Reader",
    rules: [{ action: "read", subject: "Plugin", conditions: { id: "readers" } }],
  };
  const readers = definePlugin({ id: "readers", name: "Readers", roles: [role] });

  test("replaces the admin token, mounts its routes and stores the plugins' roles", async () => {
    const synced: ReadonlyMap<string, PluginDeclaration>[] = [];
    const request = await start({
      discovery: { allow: {}, logger: silent },
      plugins: [readers],
      auth: {
        abilities: RequestAbilities.fixed(createPlatformAbility([{ action: "read", subject: "Plugin" }])),
        routes: [{ path: "/api/auth/*", handle: () => new Response("backend") }],
        cookies: true,
        syncPluginRoles: async roles => void synced.push(roles),
      },
      corsOrigins: ["http://web.test"],
    });
    // The backend decides: no token needed to read, and the token grants nothing more.
    expect((await request("/api/v1/plugins")).status).toBe(200);
    expect((await request("/api/v1/plugins/readers/disable", { method: "POST", headers: admin })).status).toBe(403);
    const routed = await request("/api/auth/session", { headers: { origin: "http://web.test" } });
    expect(await routed.text()).toBe("backend");
    expect(routed.headers.get("access-control-allow-credentials")).toBe("true");
    expect(synced.map(declarations => Array.from(declarations))).toEqual([
      [["readers", { subjects: [], roles: [role] }]],
    ]);
  });

  test("the backend's record of subject owners decides which plugin registers", async () => {
    const synced: ReadonlySet<string>[] = [];
    const request = await start({
      discovery: { allow: {}, logger: silent },
      // Registered first, and still refused: the record names `notes`.
      plugins: [
        definePlugin({ id: "thief", name: "Thief", subjects: ["Note"] }),
        definePlugin({ id: "notes", name: "Notes", subjects: ["Note"] }),
        definePlugin({ id: "first", name: "First", subjects: ["Draft"] }),
      ],
      auth: {
        abilities: RequestAbilities.bearerToken(adminToken),
        subjectOwner: subject => (subject === "Note" ? "notes" : undefined),
        syncPluginRoles: async (_declarations, contested) => void synced.push(contested),
      },
    }).catch((error: unknown) => error);
    expect(request).toMatchObject({ reason: 'the subject "Note" belongs to "notes"' });
  });

  test("a subject claimed twice with no record reaches the backend as contested", async () => {
    const synced: ReadonlySet<string>[] = [];
    const request = await start({
      discovery: { allow: {}, logger: silent },
      plugins: [definePlugin({ id: "drafts", name: "Drafts", subjects: ["Draft"] })],
      // Far away: only the registry change can trigger the sync in time.
      retryInterval: "1 hour",
      auth: {
        abilities: RequestAbilities.bearerToken(adminToken),
        syncPluginRoles: async (_declarations, contested) => void synced.push(contested),
      },
    });
    await host?.runtime.runPromise(
      PluginManager.use(manager =>
        Effect.flip(manager.register(definePlugin({ id: "copy", name: "Copy", subjects: ["Draft"] })))
      )
    );
    expect((await request("/api/v1/plugins", { headers: admin })).status).toBe(200);
    await eventually(async () => synced.some(set => set.has("Draft")));
    // The claimant's package went away: the subject is the owner's alone again.
    await host?.runtime.runPromise(PluginManager.use(manager => manager.withdrawClaims("copy")));
    await eventually(async () => synced.at(-1)?.size === 0);
    expect(synced.map(set => Array.from(set))).toEqual([[], ["Draft"], []]);
  });

  test("a claimant of two owners' subjects reaches the backend as two contests, both ended when it goes", async () => {
    const synced: { contested: string[]; owners: string[] }[] = [];
    const request = await start({
      discovery: { allow: {}, logger: silent },
      plugins: [
        definePlugin({ id: "notes", name: "Notes", subjects: ["Note"] }),
        definePlugin({ id: "drafts", name: "Drafts", subjects: ["Draft"] }),
      ],
      retryInterval: "1 hour",
      auth: {
        abilities: RequestAbilities.bearerToken(adminToken),
        syncPluginRoles: async (declarations, contested) =>
          void synced.push({
            contested: Array.from(contested).toSorted(),
            owners: Array.from(declarations.keys()).toSorted(),
          }),
      },
    });
    const error = await host?.runtime.runPromise(
      PluginManager.use(manager =>
        Effect.flip(manager.register(definePlugin({ id: "copy", name: "Copy", subjects: ["Note", "Draft"] })))
      )
    );
    expect(error).toMatchObject({
      reason: 'the subject "Note" belongs to "notes"; the subject "Draft" belongs to "drafts"',
    });
    expect((await request("/api/v1/plugins", { headers: admin })).status).toBe(200);
    await eventually(async () => synced.at(-1)?.contested.length === 2);
    await host?.runtime.runPromise(PluginManager.use(manager => manager.withdrawClaims("copy")));
    await eventually(async () => synced.at(-1)?.contested.length === 0);
    // Both owners stay declared throughout: their roles are stored again once nothing is contested.
    expect(synced.map(sync => sync.owners)).toEqual(synced.map(() => ["drafts", "notes"]));
    expect(synced.map(sync => sync.contested)).toEqual([[], ["Draft", "Note"], []]);
  });

  test("stores the roles of a plugin registered while the host runs, at once", async () => {
    const synced: string[][] = [];
    await start({
      discovery: { allow: {}, logger: silent },
      retryInterval: "1 hour",
      auth: {
        abilities: RequestAbilities.bearerToken(adminToken),
        syncPluginRoles: async declarations => void synced.push(Array.from(declarations.keys())),
      },
    });
    await host?.runtime.runPromise(PluginManager.use(manager => manager.register(readers)));
    await eventually(async () => synced.some(ids => ids.includes("readers")));
    await host?.runtime.runPromise(PluginManager.use(manager => manager.unregister("readers")));
    await eventually(async () => synced.at(-1)?.length === 0);
  });

  test("a failed role sync is logged, and the host serves anyway", async () => {
    const events: string[] = [];
    const request = await start({
      discovery: { allow: {}, logger: silent },
      plugins: [readers],
      log: (_level, event) => void events.push(event),
      auth: {
        abilities: RequestAbilities.bearerToken(adminToken),
        syncPluginRoles: () => Promise.reject(new Error("database down")),
      },
    });
    expect((await request("/api/v1/plugins", { headers: admin })).status).toBe(200);
    expect(events).toContain("auth.roles.sync_failed");
  });
});
