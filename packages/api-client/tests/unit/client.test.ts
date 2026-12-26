import { afterAll, describe, expect, spyOn, test } from "bun:test";
import { createHostClient } from "../../src";

// A stand-in for the host: the client is only about how requests leave and answers come back.
const seen: { method: string; path: string; authorization: string | null }[] = [];
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    seen.push({ method: request.method, path: pathname, authorization: request.headers.get("authorization") });
    if (pathname === "/api/v1/plugins/slow/enable") await Bun.sleep(500);
    // A proxy's error page labelled JSON, and an empty success: bodies Eden cannot parse.
    if (pathname === "/api/v1/plugins/proxied") {
      return new Response("<html><h1>Bad gateway</h1></html>", {
        status: 502,
        headers: { "content-type": "application/json" },
      });
    }
    if (pathname === "/api/v1/plugins/empty") {
      return new Response("", { status: 200, headers: { "content-type": "application/json" } });
    }
    if (pathname === "/api/v1/plugins/nothing/disable") {
      return new Response(null, { status: 204, headers: { "content-type": "application/json" } });
    }
    if (pathname === "/api/v1/plugins/gone") {
      return Response.json(
        { type: "unknown-plugin", code: "UNKNOWN_PLUGIN", title: "Unknown plugin", status: 404 },
        { status: 404, headers: { "content-type": "application/problem+json" } }
      );
    }
    return Response.json([
      {
        id: "hello",
        name: "Hello",
        state: "enabled",
        versions: [{ version: 1, deprecated: { since: "2026-06-01T00:00:00.000Z" } }],
      },
    ]);
  },
});
afterAll(() => server.stop(true));

const baseURL = `http://127.0.0.1:${server.port}`;

describe("host client", () => {
  test("sends the configured headers and keeps ISO dates as strings", async () => {
    seen.length = 0;
    const client = createHostClient(baseURL, { headers: { authorization: "Bearer t" } });
    const { data, error } = await client.api.v1.plugins.get();
    expect(error).toBeNull();
    expect(data?.[0]?.versions?.[0]?.deprecated?.since).toBe("2026-06-01T00:00:00.000Z");
    expect(seen).toEqual([{ method: "GET", path: "/api/v1/plugins", authorization: "Bearer t" }]);
  });

  test("hands a valid JSON answer to Eden as it arrived", async () => {
    const { response } = await createHostClient(baseURL).api.v1.plugins.get();
    expect(response?.url).toBe(`${baseURL}/api/v1/plugins`);
    expect(response?.headers.get("content-type")).toStartWith("application/json");
  });

  test("returns the problem document of an error answer", async () => {
    const { data, error, status } = await createHostClient(baseURL).api.v1.plugins({ id: "gone" }).get();
    expect(data).toBeNull();
    expect(status).toBe(404);
    expect(error?.value).toMatchObject({ code: "UNKNOWN_PLUGIN" });
  });

  test("keeps the real status of a JSON answer whose body does not parse", async () => {
    const client = createHostClient(baseURL);
    const proxied = await client.api.v1.plugins({ id: "proxied" }).get();
    expect(proxied.status).toBe(502);
    expect(proxied.response).toBeDefined();
    expect(proxied.error?.value as unknown).toBe("<html><h1>Bad gateway</h1></html>");
    const empty = await client.api.v1.plugins({ id: "empty" }).get();
    expect(empty.status).toBe(200);
    expect(empty.error).toBeNull();
    expect(empty.data as unknown).toBe("");
  });

  test("rebuilds a JSON-labelled answer without a body with no body", async () => {
    // Browsers refuse `new Response("", { status: 204 })`; Bun accepts it, hence the body check.
    const { status, error, response } = await createHostClient(baseURL)
      .api.v1.plugins({ id: "nothing" })
      .disable.post();
    expect(status).toBe(204);
    expect(error).toBeNull();
    expect(response?.body).toBeNull();
  });

  test("aborts a request past the timeout, once, without a response", async () => {
    seen.length = 0;
    const client = createHostClient(baseURL, { timeoutMs: 50 });
    const { error, response } = await client.api.v1.plugins({ id: "slow" }).enable.post();
    expect(error).not.toBeNull();
    expect(response).toBeUndefined();
    expect(seen).toHaveLength(1);
    // A fresh signal per request: the next one is not aborted at once.
    expect((await client.api.v1.plugins.get()).error).toBeNull();
  });

  test("creates one timeout signal per request", async () => {
    const timeout = spyOn(AbortSignal, "timeout");
    try {
      await createHostClient(baseURL, { timeoutMs: 1000 }).api.v1.plugins({ id: "x" }).enable.post();
      expect(timeout).toHaveBeenCalledTimes(1);
    } finally {
      timeout.mockRestore();
    }
  });

  test("sends cookies only when asked to", async () => {
    const calls = spyOn(globalThis, "fetch");
    try {
      await createHostClient(baseURL, { credentials: "include" }).api.v1.plugins.get();
      await createHostClient(baseURL).api.v1.plugins.get();
      expect(calls.mock.calls.map(([, init]) => init?.credentials)).toEqual(["include", undefined]);
    } finally {
      calls.mockRestore();
    }
  });
});
