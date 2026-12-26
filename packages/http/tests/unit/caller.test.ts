import { describe, expect, test } from "bun:test";
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { createPlatformAbility, everything } from "@neotamia/ntplatform-sdk/abilities";
import { Http, type Principal } from "@neotamia/ntplatform-sdk/http";
import { Effect, Layer } from "effect";
import { RequestAbilities } from "@/abilities";
import { admin, makeHost, problemOf } from "./support";

const ada: Principal = { id: "user-1", displayName: "Ada", email: "ada@example.test" };

/** A port that names Ada for `x-user: ada`, and grants her reading plugins. */
const sessions = Layer.succeed(RequestAbilities, {
  forRequest: request =>
    Effect.succeed(
      request.headers.get("x-user") === "ada"
        ? { ability: createPlatformAbility([{ action: "read", subject: "Plugin" }]), principal: ada }
        : { ability: createPlatformAbility(), principal: undefined }
    ),
});

/** Answers what the host told the plugin about the caller. */
const whoami = definePlugin({
  id: "whoami",
  name: "Who am I",
  requires: [Http],
  enable: Effect.gen(function* () {
    const http = yield* Http;
    yield* http.mount(1, request => {
      const context = http.context(request);
      return Response.json({
        principal: context?.principal ?? null,
        canRead: context?.ability.can("read", "Plugin") ?? false,
        cookie: request.headers.get("cookie"),
      });
    });
  }),
});

describe("the caller of a request", () => {
  test("GET /api/v1/me answers who the caller is and the rules of their ability", async () => {
    const { request } = makeHost({ abilities: sessions });
    const me = await request("/api/v1/me", { headers: { "x-user": "ada" } });
    expect(me.status).toBe(200);
    expect(me.headers.get("cache-control")).toBe("no-store");
    expect(await me.json()).toEqual({ principal: ada, rules: [{ action: "read", subject: "Plugin" }] });
    expect(await (await request("/api/v1/me")).json()).toEqual({ principal: null, rules: [] });
  });

  test("the admin token grants everything to nobody in particular", async () => {
    const { request } = makeHost();
    expect(await (await request("/api/v1/me", { headers: admin })).json()).toEqual({
      principal: null,
      rules: [...everything],
    });
    expect(await (await request("/api/v1/me")).json()).toEqual({ principal: null, rules: [] });
  });

  test("a plugin gets the principal and the ability, never the credentials", async () => {
    const { request, manager } = makeHost({ abilities: sessions });
    await manager(m => Effect.andThen(m.register(whoami), m.enable("whoami")));
    const known = await request("/api/plugins/whoami/v1/", { headers: { "x-user": "ada", cookie: "session=secret" } });
    expect(await known.json()).toEqual({ principal: ada, canRead: true, cookie: null });
    const anonymous = await request("/api/plugins/whoami/v1/");
    expect(await anonymous.json()).toEqual({ principal: null, canRead: false, cookie: null });
  });
});

describe("the admin token next to another backend", () => {
  const abilities = RequestAbilities.bearerTokenOr("machine-client-token", sessions);

  test("checks a request with an Authorization header against the token only", async () => {
    const { request } = makeHost({ abilities });
    const machine = await request("/api/v1/me", { headers: { authorization: "Bearer machine-client-token" } });
    expect(await machine.json()).toEqual({ principal: null, rules: [...everything] });
    // A wrong token never falls back to the session, even with one.
    const wrong = await request("/api/v1/me", { headers: { authorization: "Bearer nope", "x-user": "ada" } });
    expect(await wrong.json()).toEqual({ principal: null, rules: [] });
  });

  test("leaves every other request to the other backend", async () => {
    const { request } = makeHost({ abilities });
    const session = await request("/api/v1/me", { headers: { "x-user": "ada" } });
    expect(await session.json()).toMatchObject({ principal: ada });
  });

  test("without a token, is the other backend alone", async () => {
    const { request } = makeHost({ abilities: RequestAbilities.bearerTokenOr(undefined, sessions) });
    const bearer = await request("/api/v1/me", { headers: { authorization: "Bearer ", "x-user": "ada" } });
    expect(await bearer.json()).toMatchObject({ principal: ada });
  });
});

describe("host routes", () => {
  const origin = "http://dashboard.test";
  const echo = {
    path: "/api/auth/*",
    handle: async (request: Request, { requestId }: { readonly requestId: string }) =>
      Response.json({ path: new URL(request.url).pathname, body: await request.text(), requestId }),
  };

  test("serve the request untouched, with the host's request id and CORS", async () => {
    const { request } = makeHost({ hostRoutes: [echo], corsOrigins: [origin] });
    const response = await request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ email: "ada@example.test" }),
    });
    expect(response.status).toBe(200);
    const requestId = response.headers.get("x-request-id");
    expect(await response.json()).toEqual({
      path: "/api/auth/sign-in/email",
      body: JSON.stringify({ email: "ada@example.test" }),
      requestId,
    });
    expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    // Credentials only for a backend that asks for them.
    expect(response.headers.get("access-control-allow-credentials")).toBeNull();
  });

  test("let the CORS origins send cookies when the backend asks for it", async () => {
    const { request } = makeHost({ hostRoutes: [echo], corsOrigins: [origin], corsCredentials: true });
    const preflight = await request("/api/auth/sign-out", {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": "POST" },
    });
    expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
    expect(preflight.headers.get("access-control-allow-credentials")).toBe("true");
    const other = await request("/api/auth/sign-out", { headers: { origin: "http://evil.test" } });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
  });

  test("get the socket's peer from a listener, and nothing without one", async () => {
    const peer = {
      path: "/api/auth/*",
      handle: (_request: Request, { socketAddress }: { readonly socketAddress: string | undefined }) =>
        Response.json({ socketAddress: socketAddress ?? null }),
    };
    const { app, request } = makeHost({ hostRoutes: [peer] });
    expect(await (await request("/api/auth/peer")).json()).toEqual({ socketAddress: null });
    const { promise: listening, resolve } = Promise.withResolvers<number>();
    app.listen({ hostname: "127.0.0.1", port: 0 }, server => resolve(server.port ?? 0));
    try {
      const port = await listening;
      const answer = await fetch(`http://127.0.0.1:${port}/api/auth/peer`);
      expect(((await answer.json()) as { socketAddress: string }).socketAddress).toMatch(/127\.0\.0\.1$/);
    } finally {
      await app.stop(true);
    }
  });

  test("never take the platform API's paths", () => {
    for (const path of ["/api/v1/*", "/api/v1", "/api/plugins/*"]) {
      expect(() => makeHost({ hostRoutes: [{ ...echo, path }] })).toThrow("overlaps the platform API");
    }
  });

  test("a path no route serves stays a problem document", async () => {
    const { request } = makeHost({ hostRoutes: [echo] });
    const missing = await request("/api/other");
    expect(missing.status).toBe(404);
    expect(await problemOf(missing)).toMatchObject({ code: "NOT_FOUND" });
  });
});
