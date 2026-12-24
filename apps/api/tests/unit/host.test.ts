import { afterEach, describe, expect, test } from "bun:test";
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { Effect } from "effect";
import { createHost, idleTimeoutSeconds, type Host } from "@/host";

const adminToken = "playground-admin-token";
const admin = { authorization: `Bearer ${adminToken}` };
let host: Host | undefined;

afterEach(async () => {
  await host?.runtime.dispose();
  host = undefined;
});

async function start() {
  host = await createHost({ corsOrigins: [], adminToken, log: () => {} });
  const { app } = host;
  return (path: string, init?: RequestInit) => app.handle(new Request(`http://localhost${path}`, init));
}

describe("playground host", () => {
  test("enables the example plugin at boot", async () => {
    const request = await start();
    const response = await request("/api/v1/plugins", { headers: admin });
    expect(await response.json()).toEqual([
      { id: "example", name: "Example", state: "enabled", versions: [{ version: 1 }] },
    ]);
    expect((await request("/api/v1/plugins")).status).toBe(403);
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
});

describe("listener idle timeout", () => {
  test("covers a release, a migration run and an enable per plugin, within Bun's limit", () => {
    const fast = { enableTimeout: "10 seconds", disableTimeout: "10 seconds", migrationTimeout: "10 seconds" } as const;
    expect(idleTimeoutSeconds(1, fast)).toBe(35);
    expect(idleTimeoutSeconds(3, fast)).toBe(95);
    // The default migration timeout alone (5 minutes) exceeds Bun's limit.
    expect(idleTimeoutSeconds(1, { ...fast, migrationTimeout: "5 minutes" })).toBe(255);
  });
});

describe("shutdown", () => {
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
