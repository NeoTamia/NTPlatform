import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { Effect } from "effect";
import { admin, makeHost, problemOf } from "./support";

const corsOrigins = ["http://localhost:3000", /^https:\/\/(?:[a-z0-9-]+\.)+ntplatform\.localhost$/];

describe("CORS", () => {
  const { request } = makeHost({ corsOrigins });

  test("allows a listed origin and exposes the API headers", async () => {
    const response = await request("/health", { headers: { origin: "http://localhost:3000" } });
    expect(response.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
    expect(response.headers.get("access-control-allow-credentials")).toBeNull();
    expect(response.headers.get("access-control-expose-headers")).toContain("x-request-id");
  });

  test("allows an origin that matches a pattern", async () => {
    const origin = "https://web.feature.ntplatform.localhost";
    const response = await request("/health", { headers: { origin } });
    expect(response.headers.get("access-control-allow-origin")).toBe(origin);
  });

  test("refuses any other origin", async () => {
    for (const origin of ["http://evil.example", "https://ntplatform.localhost.evil.example"]) {
      // oxlint-disable-next-line no-await-in-loop
      const response = await request("/health", { headers: { origin } });
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
    }
  });

  test("answers a preflight, cached for two hours", async () => {
    const response = await request("/api/v1/plugins/example/enable", {
      method: "OPTIONS",
      headers: {
        origin: "http://localhost:3000",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization",
      },
    });
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("http://localhost:3000");
    expect(response.headers.get("access-control-max-age")).toBe("7200");
    expect(response.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("authorization");
  });
});

describe("readiness", () => {
  test("503 NOT_READY while the host's dependencies do not answer", async () => {
    let ready = false;
    const { request } = makeHost({ isReady: async () => ready });
    const response = await request("/ready");
    expect(response.status).toBe(503);
    expect(await problemOf(response)).toMatchObject({ code: "NOT_READY", title: "Not ready" });
    ready = true;
    expect(await (await request("/ready")).json()).toEqual({ status: "ready" });
  });
});

describe("on a real Bun listener", () => {
  const host = makeHost({ corsOrigins });
  // Elysia 2 compiles routes asynchronously and calls back once the server listens.
  beforeAll(() => new Promise<void>(resolve => host.app.listen({ hostname: "127.0.0.1", port: 0 }, () => resolve())));
  afterAll(async () => {
    await host.app.stop();
    await host.runtime.dispose();
  });

  test("serves the admin API and plugin routes over HTTP", async () => {
    const greeter = definePlugin({
      id: "greeter",
      name: "Greeter",
      requires: [Http],
      enable: Effect.flatMap(Http, http =>
        http.mount(1, async request =>
          Response.json({ hello: await request.text(), path: new URL(request.url).pathname })
        )
      ),
    });
    await host.manager(m => m.register(greeter));
    const base = `http://127.0.0.1:${host.app.server?.port}`;

    const enabled = await fetch(`${base}/api/v1/plugins/greeter/enable`, { method: "POST", headers: admin });
    expect(await enabled.json()).toMatchObject({ state: "enabled", versions: [{ version: 1 }] });
    const served = await fetch(`${base}/api/plugins/greeter/v1/hi`, { method: "POST", body: "world" });
    expect(served.headers.get("x-request-id")).toBeString();
    expect(await served.json()).toEqual({ hello: "world", path: "/hi" });
    const raw = await fetch(`${base}/api/plugins/greeter/v1//evil.example/x`);
    expect(await raw.json()).toMatchObject({ path: "//evil.example/x" });
  });

  test("a client that leaves before the answer does not leave its body held", async () => {
    const requests = 20;
    const released = Promise.withResolvers<void>();
    let cancelled = 0;
    const chunk = new Uint8Array(256 * 1024);
    const large = definePlugin({
      id: "large",
      name: "Large",
      requires: [Http],
      enable: Effect.flatMap(Http, http =>
        http.mount(1, async () => {
          // Answers after the client gave up: Bun never reads this body.
          await Bun.sleep(50);
          return new Response(
            new ReadableStream<Uint8Array>({
              pull: controller => controller.enqueue(chunk),
              cancel: () => {
                if (++cancelled === requests) released.resolve();
              },
            })
          );
        })
      ),
    });
    await host.manager(m => Effect.andThen(m.register(large), m.enable("large")));
    const base = `http://127.0.0.1:${host.app.server?.port}`;
    await Promise.all(
      Array.from({ length: requests }, async () => {
        const client = new AbortController();
        const pending = fetch(`${base}/api/plugins/large/v1/blob`, { signal: client.signal }).catch(() => undefined);
        await Bun.sleep(10);
        client.abort();
        await pending;
      })
    );
    const timeout = Bun.sleep(3000).then(() => "timed out");
    expect(await Promise.race([released.promise.then(() => "released"), timeout])).toBe("released");
    expect(cancelled).toBe(requests);
  });
});
