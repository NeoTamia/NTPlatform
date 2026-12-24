import { afterEach, describe, expect, test } from "bun:test";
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
    expect(await (await request("/api/plugins/example/v1/notes")).json()).toEqual([]);
  });
});

describe("listener idle timeout", () => {
  test("covers a release and an enable per plugin, within Bun's limit", () => {
    expect(idleTimeoutSeconds(1, "10 seconds", "10 seconds")).toBe(25);
    expect(idleTimeoutSeconds(3, "10 seconds", "10 seconds")).toBe(65);
    expect(idleTimeoutSeconds(100, "10 seconds", "10 seconds")).toBe(255);
  });
});
