/**
 * What a plugin's code fails with never reaches the logs nor the admin API: only its type does.
 * Each plugin here fails with an error whose message and class name are a secret it could have
 * read from a file, and the whole host runs (manager, loader, HTTP app) with its default loggers.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MigrationFailed, PluginMigrator } from "@neotamia/ntplatform-core";
import { PluginLoader } from "@neotamia/ntplatform-core/discovery";
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { Effect, Layer } from "effect";
import { createHost, type Host, type HostOptions } from "@/host";

const secret = "/run/secrets/token-XYZ";
const adminToken = "plugin-errors-admin-token";
const admin = { authorization: `Bearer ${adminToken}` };

/** An error that says the secret in its message and in its class name. */
class Leak extends Error {
  override name = secret;
}
/** The same, as the source of a plugin module. */
const leakSource = `class Leak extends Error { name = ${JSON.stringify(secret)}; }`;

let host: Host | undefined;
const temporary: string[] = [];
/** Every line the host wrote: the console (manager, loader, Effect) and the HTTP log. */
let lines: string[] = [];
const spies: { mockRestore(): void }[] = [];

beforeEach(() => {
  lines = [];
  for (const level of ["log", "info", "warn", "error", "debug", "trace"] as const) {
    spies.push(
      spyOn(console, level).mockImplementation((...args: unknown[]) => {
        lines.push(args.map(arg => (typeof arg === "string" ? arg : Bun.inspect(arg))).join(" "));
      })
    );
  }
});

afterEach(async () => {
  await host?.runtime.dispose();
  host = undefined;
  for (const spy of spies.splice(0)) spy.mockRestore();
  await Promise.all(temporary.splice(0).map(path => rm(path, { recursive: true, force: true })));
});

async function start(options: Partial<HostOptions> = {}) {
  host = await createHost({
    corsOrigins: [],
    adminToken,
    log: (level, event, fields) => void lines.push(JSON.stringify({ level, event, ...fields })),
    discovery: { allow: {} },
    ...options,
  });
  const { app } = host;
  return (path: string, init?: RequestInit) => app.handle(new Request(`http://localhost${path}`, init));
}

/** The admin API's answers on the plugins and on the packages that did not load. */
async function adminViews(request: Awaited<ReturnType<typeof start>>) {
  const plugins = await (await request("/api/v1/plugins", { headers: admin })).text();
  const loadFailures = await (await request("/api/v1/plugin-load-failures", { headers: admin })).text();
  return { plugins, loadFailures };
}

/** Polls `check` until it holds. */
async function eventually(check: () => boolean | Promise<boolean>, deadline = Date.now() + 3000): Promise<void> {
  if (await check()) return;
  if (Date.now() > deadline) throw new Error("condition not met in time");
  await Bun.sleep(20);
  return eventually(check, deadline);
}

const logged = (message: string) => lines.some(line => line.includes(`"${message}"`));

function expectNoSecret(...texts: string[]) {
  // Something was written: an empty capture would prove nothing.
  expect(lines.length).toBeGreaterThan(0);
  for (const text of [...lines, ...texts]) expect(text).not.toContain(secret);
}

/** A plugins directory whose packages resolve `effect` and the SDK from this app. */
async function pluginsDirectory() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ntplatform-errors-")));
  temporary.push(root);
  await symlink(join(import.meta.dir, "..", "..", "node_modules"), join(root, "node_modules"));
  const directory = join(root, "plugins");
  await mkdir(directory);
  const write = async (id: string, source: string) => {
    await mkdir(join(directory, id, "src"), { recursive: true });
    await writeFile(
      join(directory, id, "package.json"),
      JSON.stringify({ name: id, version: "1.0.0", ntplatform: { id, plugin: "./src/plugin.ts" } })
    );
    await writeFile(join(directory, id, "src", "plugin.ts"), source);
  };
  return { root, directory, write };
}

const pluginSource = (id: string, enable: string) => `import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Effect } from "effect";
${leakSource}
export default definePlugin({ id: "${id}", name: "${id}", enable: ${enable} });
`;

const migrating = (id: string) => definePlugin({ id, name: id, migrations: `/plugins/${id}/migrations` });

describe("a plugin's error text", () => {
  test("stays out of the logs and the status when its enable fails", async () => {
    const failing = definePlugin({ id: "failing", name: "Failing", enable: Effect.fail(new Leak(secret)) });
    const request = await start({ plugins: [failing] });

    const enabled = await (await request("/api/v1/plugins/failing/enable", { method: "POST", headers: admin })).json();
    expect(enabled).toMatchObject({
      state: "failed",
      failure: { reason: "error", errorType: "Error", message: "enable failed (Error)", hostMessage: true },
    });
    expect(logged("plugin failed")).toBe(true);
    const views = await adminViews(request);
    expectNoSecret(JSON.stringify(enabled), views.plugins, views.loadFailures);
  });

  test("stays out of the logs when its release fails", async () => {
    const releasing = definePlugin({
      id: "releasing",
      name: "Releasing",
      enable: Effect.addFinalizer(() => Effect.die(new Leak(secret))),
    });
    const request = await start({ plugins: [releasing] });
    const disabled = await (
      await request("/api/v1/plugins/releasing/disable", { method: "POST", headers: admin })
    ).json();
    expect(disabled).toMatchObject({ state: "disabled" });

    expect(lines.find(line => line.includes('"plugin release failed"'))).toContain('"errorType":"Error"');
    const views = await adminViews(request);
    expectNoSecret(JSON.stringify(disabled), views.plugins, views.loadFailures);
  });

  test("stays out of the logs and the status when its migrations fail, at once or in the background", async () => {
    // What a database answers to a migration may quote it: the migrator keeps it as the cause.
    const migrator = Layer.succeed(PluginMigrator, {
      migrate: ({ pluginId }) =>
        Effect.andThen(
          Effect.sleep(pluginId === "slow" ? "150 millis" : "0 millis"),
          Effect.fail(new MigrationFailed({ pluginId, cause: new Leak(secret) }))
        ),
    });
    const request = await start({
      plugins: [migrating("broken"), migrating("slow")],
      migrator,
      migrationTimeout: "50 millis",
    });

    const statuses = await (await request("/api/v1/plugins", { headers: admin })).json();
    expect(statuses).toMatchObject([
      { id: "broken", failure: { reason: "migration", errorType: "MigrationFailed", message: "migrations failed" } },
      { id: "slow", failure: { reason: "pending" } },
    ]);
    await eventually(() => logged("plugin migrations failed in the background"));
    const views = await adminViews(request);
    expectNoSecret(views.plugins, views.loadFailures);
  });

  test("stays out of the logs, the status and the load failures when an upgrade does not start", async () => {
    const { root, directory, write } = await pluginsDirectory();
    await write("upgraded", pluginSource("upgraded", "Effect.void"));
    const request = await start({ discovery: { directory, allow: { paths: [root] } } });
    expect(JSON.parse((await adminViews(request)).plugins)).toMatchObject([{ id: "upgraded", state: "enabled" }]);

    await write("upgraded", pluginSource("upgraded", `Effect.fail(new Leak(${JSON.stringify(secret)}))`));
    const error = await host!.runtime.runPromise(PluginLoader.use(loader => Effect.flip(loader.upgrade("upgraded"))));
    expect(error).toMatchObject({ _tag: "ReplaceFailed", failure: "error", errorType: "Error", restored: true });

    expect(logged("plugin not loaded")).toBe(true);
    const views = await adminViews(request);
    expect(JSON.parse(views.loadFailures)).toMatchObject([
      { package: "upgraded", error: "ReplaceFailed", installed: true },
    ]);
    expectNoSecret(views.plugins, views.loadFailures);
  });

  test("stays out of the logs and the answer when a reload through the admin API fails", async () => {
    const { root, directory, write } = await pluginsDirectory();
    await write("reloaded", pluginSource("reloaded", "Effect.void"));
    const request = await start({ discovery: { directory, allow: { paths: [root] } } });
    const reload = () => request("/api/v1/plugins/reloaded/reload", { method: "POST", headers: admin });

    await write("reloaded", pluginSource("reloaded", `Effect.fail(new Leak(${JSON.stringify(secret)}))`));
    const started = await reload();
    expect(started.status).toBe(409);
    const startBody = await started.text();
    expect(JSON.parse(startBody)).toMatchObject({ code: "PLUGIN_RELOAD_FAILED", loadError: "ReplaceFailed" });

    await write("reloaded", `${leakSource}\nthrow new Leak(${JSON.stringify(secret)});\n`);
    const imported = await reload();
    const importBody = await imported.text();
    expect(JSON.parse(importBody)).toMatchObject({
      code: "PLUGIN_RELOAD_FAILED",
      loadError: "ImportFailed",
      detail: "Cannot import the plugin module (it threw an error)",
    });
    const views = await adminViews(request);
    expectNoSecret(startBody, importBody, views.plugins, views.loadFailures);
  });

  test("stays out of the logs and the load failures when its module throws on import", async () => {
    const { root, directory, write } = await pluginsDirectory();
    await write("throwing", `${leakSource}\nthrow new Leak(${JSON.stringify(secret)});\n`);
    const request = await start({ discovery: { directory, allow: { paths: [root] } } });

    expect(lines.find(line => line.includes('"plugin not loaded"'))).toContain('"cause":"Error"');
    const views = await adminViews(request);
    expect(JSON.parse(views.loadFailures)).toMatchObject([
      { package: "throwing", error: "ImportFailed", message: "Cannot import the plugin module (it threw an error)" },
    ]);
    expectNoSecret(views.plugins, views.loadFailures);
  });

  test("stays out of the logs when one of its handlers throws, as a defect of the runner", async () => {
    const throwing = definePlugin({
      id: "handler",
      name: "Handler",
      requires: [Http],
      enable: Effect.flatMap(Http, http =>
        http.mount(1, () => {
          throw new Leak(secret);
        })
      ),
    });
    const request = await start({ plugins: [throwing] });
    const response = await request("/api/plugins/handler/v1/anything", { headers: admin });
    expect(response.status).toBe(500);

    expect(lines.find(line => line.includes('"request.failed"'))).toContain('"errorType":"Error"');
    expectNoSecret(await response.text());
  });

  test("stays out of what the runtime writes when its response stream fails", async () => {
    // A real listener in a process of its own: the runtime itself prints a failed stream's error
    // to stderr, which no logger sees.
    const child = Bun.spawn(["bun", join(import.meta.dir, "..", "fixtures", "stream-host.ts"), secret, adminToken], {
      cwd: join(import.meta.dir, "..", ".."),
      stdout: "pipe",
      stderr: "pipe",
    });
    const output = { stdout: "", stderr: "" };
    const collect = async (stream: ReadableStream<Uint8Array>, into: "stdout" | "stderr") => {
      const decoder = new TextDecoder();
      for await (const chunk of stream) output[into] += decoder.decode(chunk, { stream: true });
    };
    const collected = Promise.all([collect(child.stdout, "stdout"), collect(child.stderr, "stderr")]);
    try {
      await eventually(() => /\{"port":\d+\}/u.test(output.stdout), Date.now() + 10_000);
      const port = /\{"port":(?<port>\d+)\}/u.exec(output.stdout)?.groups?.["port"];
      // The stream fails on its first read: the client sees a cut connection.
      const download = fetch(`http://127.0.0.1:${port}/api/plugins/streaming/v1/events`, { headers: admin });
      await expect(download.then(response => response.text())).rejects.toThrow();
      // The plugin's logger reports it; the runtime would write its own report right after.
      await eventually(() => output.stderr.includes('"plugin stream failed"'));
      await Bun.sleep(200);
    } finally {
      child.kill();
      await collected;
    }
    expect(output.stdout + output.stderr).not.toContain(secret);
    expect(output.stderr).toContain('"errorType":"Error"');
    // Every line is a log line: the runtime printed no error of its own.
    for (const line of output.stderr.split("\n").filter(Boolean)) expect(() => JSON.parse(line)).not.toThrow();
  });
});
