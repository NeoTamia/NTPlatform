import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PluginManager } from "@neotamia/ntplatform-core";
import { testDatabaseUrl } from "@neotamia/ntplatform-database/test-support";
import { createHttpApp, makePluginRoutes } from "@neotamia/ntplatform-http";
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { defineRoles } from "@neotamia/ntplatform-sdk/abilities";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { Context, Effect, Layer, ManagedRuntime } from "effect";
import postgres from "postgres";
import { AuthAdminError, createBetterAuthBackend, migrateAuth, type BetterAuthBackend } from "@/index";

const api = "http://api.ntplatform.test";
const dashboard = "http://web.ntplatform.test";
const secret = "integration-secret-that-is-long-enough-0123456789";
const adminPassword = "admin-password-for-tests";
const password = "operator-password-for-tests";

/** Plugin `alpha` offers an operator role on itself; `bravo` none; `rogue` one that would grant everything. */
const alpha = definePlugin({
  id: "alpha",
  name: "Alpha",
  requires: [Http],
  roles: defineRoles([
    {
      id: "operator",
      name: "Alpha operator",
      rules: [{ action: ["read", "enable", "disable"], subject: "Plugin", conditions: { id: "alpha" } }],
    },
  ]),
  enable: Effect.gen(function* () {
    const http = yield* Http;
    // Answers who the host says the caller is.
    yield* http.mount(1, request => Response.json({ principal: http.context(request)?.principal ?? null }));
  }),
});
const bravo = definePlugin({ id: "bravo", name: "Bravo" });
const rogue = definePlugin({
  id: "rogue",
  name: "Rogue",
  roles: defineRoles([{ id: "everything", name: "Everything", rules: [{ action: "manage", subject: "all" }] }]),
});

let backend: BetterAuthBackend;
let signUpBackend: BetterAuthBackend;
let runtime: ManagedRuntime.ManagedRuntime<PluginManager | never, never>;
let request: (path: string, init?: RequestInit) => Promise<Response>;
let signUpRequest: (path: string, init?: RequestInit) => Promise<Response>;
let sql: postgres.Sql;

function hostOf(instance: BetterAuthBackend) {
  const routes = makePluginRoutes();
  const host = ManagedRuntime.make(
    Layer.merge(
      PluginManager.layer({
        logger: () => ({ info: () => {}, warn: () => {}, error: () => {} }),
        services: Context.make(Http, routes.http),
      }),
      instance.abilities
    )
  );
  const app = createHttpApp({
    runtime: host,
    routes,
    hostRoutes: instance.routes,
    corsOrigins: [dashboard],
    corsCredentials: true,
    log: () => {},
  });
  return {
    runtime: host,
    request: (path: string, init: RequestInit = {}) => app.handle(new Request(`${api}${path}`, init)),
  };
}

/** Every cookie a sign-in sets, as a browser sends them back in `Cookie`, the session first. */
function sessionCookieOf(response: Response): string {
  const pairs = response.headers.getSetCookie().map(line => line.split(";")[0] ?? "");
  const session = pairs.find(pair => pair.startsWith("ntplatform.session_token="));
  if (!session) throw new Error(`no session cookie (status ${response.status})`);
  return [session, ...pairs.filter(pair => pair !== session)].join("; ");
}

async function signIn(email: string, secretPassword: string) {
  const response = await request("/api/auth/sign-in/email", {
    method: "POST",
    headers: { origin: dashboard, "content-type": "application/json" },
    body: JSON.stringify({ email, password: secretPassword }),
  });
  expect(response.status).toBe(200);
  return sessionCookieOf(response);
}

const asUser = (cookie: string, init: RequestInit & { readonly origin?: string | null } = {}) => {
  const { origin = dashboard, ...rest } = init;
  return { ...rest, headers: { cookie, ...(origin === null ? {} : { origin }) } };
};

beforeAll(async () => {
  const databaseUrl = testDatabaseUrl();
  sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  // A fresh schema: the migrations run from the start.
  await sql`drop schema if exists ntplatform_auth cascade`;
  await sql`drop table if exists ntplatform_migrations.ntplatform_auth`;
  await migrateAuth(databaseUrl);
  // Sign-ins follow each other quickly here: rate limiting has its own tests.
  const common = { clientAddress: { trustedProxies: "none" }, rateLimit: false } as const;
  backend = createBetterAuthBackend({ ...common, databaseUrl, secret, baseURL: api, trustedOrigins: [dashboard] });
  signUpBackend = createBetterAuthBackend({
    ...common,
    databaseUrl,
    secret,
    baseURL: api,
    trustedOrigins: [dashboard],
    allowSignUp: true,
  });
  await backend.ensurePlatformRoles();
  const host = hostOf(backend);
  runtime = host.runtime;
  request = host.request;
  signUpRequest = hostOf(signUpBackend).request;
  await runtime.runPromise(
    PluginManager.use(manager =>
      Effect.gen(function* () {
        for (const plugin of [alpha, bravo, rogue]) yield* manager.register(plugin);
        yield* manager.enable("alpha");
      })
    )
  );
});

afterAll(async () => {
  await runtime?.dispose();
  await backend?.close();
  await signUpBackend?.close();
  await sql?.end();
});

describe("Better Auth backend", () => {
  test("creates the first administrator once, never a second one", async () => {
    await backend.createFirstAdmin({ email: "Admin@Example.test", name: "Admin", password: adminPassword });
    const again = backend.createFirstAdmin({ email: "other@example.test", name: "Other", password: adminPassword });
    await expect(again).rejects.toBeInstanceOf(AuthAdminError);
    await expect(again).rejects.toMatchObject({ code: "ADMIN_EXISTS" });
    expect(await backend.rolesOfUser("admin@example.test")).toEqual(["platform-admin"]);
    const short = backend.createUser({ email: "short@example.test", name: "Short", password: "too-short" });
    await expect(short).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  test("signs in with an email and a password, as a session cookie", async () => {
    const response = await request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { origin: dashboard, "content-type": "application/json" },
      body: JSON.stringify({ email: "admin@example.test", password: adminPassword }),
    });
    expect(response.status).toBe(200);
    const line = response.headers.getSetCookie().find(each => each.startsWith("ntplatform.session_token="));
    expect(line).toContain("HttpOnly");
    expect(line).toContain("SameSite=Lax");
    expect(response.headers.get("access-control-allow-origin")).toBe(dashboard);
    expect(response.headers.get("access-control-allow-credentials")).toBe("true");
    expect(response.headers.get("x-request-id")).toBeTruthy();
  });

  test("a wrong password is a problem document, and no cookie", async () => {
    const response = await request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { origin: dashboard, "content-type": "application/json" },
      body: JSON.stringify({ email: "admin@example.test", password: "not-the-password" }),
    });
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toStartWith("application/problem+json");
    expect(await response.json()).toEqual({
      type: "invalid-email-or-password",
      code: "INVALID_EMAIL_OR_PASSWORD",
      title: "Invalid email or password",
      status: 401,
      requestId: response.headers.get("x-request-id"),
    });
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  test("the session names the caller and grants the administrator everything", async () => {
    const cookie = await signIn("admin@example.test", adminPassword);
    const me = await request("/api/v1/me", asUser(cookie));
    expect(me.status).toBe(200);
    const body = (await me.json()) as { principal: Record<string, unknown>; rules: unknown };
    expect(body.principal).toMatchObject({ displayName: "Admin", email: "admin@example.test" });
    expect(body.principal.id).toBeString();
    expect(body.rules).toEqual([{ action: "manage", subject: "all" }]);
    const plugins = await request("/api/v1/plugins", asUser(cookie));
    expect(plugins.status).toBe(200);
    // The plugin gets the principal, never the cookie.
    const whoami = await request("/api/plugins/alpha/v1/whoami", asUser(cookie));
    expect(await whoami.json()).toEqual({ principal: body.principal });
  });

  test("an anonymous caller is nobody and may do nothing", async () => {
    const me = await request("/api/v1/me");
    expect(await me.json()).toEqual({ principal: null, rules: [] });
    expect((await request("/api/v1/plugins")).status).toBe(403);
    const whoami = await request("/api/plugins/alpha/v1/whoami");
    expect(await whoami.json()).toEqual({ principal: null });
  });

  test("stores the roles plugins declare, once, and refuses one that grants more than its plugin", async () => {
    const declared = await runtime.runPromise(PluginManager.use(manager => manager.roles));
    const sync = await backend.syncPluginRoles(declared);
    expect(sync.created).toEqual(["alpha:operator"]);
    expect(sync.refused).toEqual([
      { id: "rogue:everything", reason: "rule 1: a plugin's role cannot grant every subject" },
    ]);
    expect((await backend.syncPluginRoles(declared)).created).toEqual([]);
    const roles = await backend.listRoles();
    expect(roles.map(role => role.id)).toEqual(["alpha:operator", "platform-admin"]);
    expect(roles[0]).toMatchObject({ pluginId: "alpha", name: "Alpha operator" });
  });

  test("a role grants `enable` on its plugin and not on another one", async () => {
    await backend.createUser({ email: "operator@example.test", name: "Operator", password });
    await backend.grantRole("operator@example.test", "alpha:operator");
    const cookie = await signIn("operator@example.test", password);
    const allowed = await request("/api/v1/plugins/alpha/disable", asUser(cookie, { method: "POST" }));
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toMatchObject({ id: "alpha", state: "disabled" });
    const denied = await request("/api/v1/plugins/bravo/enable", asUser(cookie, { method: "POST" }));
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ code: "FORBIDDEN", requestId: denied.headers.get("x-request-id") });
    expect((await request("/api/v1/plugins/alpha/enable", asUser(cookie, { method: "POST" }))).status).toBe(200);
    // Taken away, the role grants nothing from the next request on.
    await backend.revokeRole("operator@example.test", "alpha:operator");
    expect((await request("/api/v1/plugins/alpha/disable", asUser(cookie, { method: "POST" }))).status).toBe(403);
    await backend.grantRole("operator@example.test", "alpha:operator");
  });

  test("a user without a role is known, and may do nothing", async () => {
    await backend.createUser({ email: "nobody@example.test", name: "Nobody", password });
    await sql`update ntplatform_auth.user set name = '' where email = 'nobody@example.test'`;
    const cookie = await signIn("nobody@example.test", password);
    const me = await request("/api/v1/me", asUser(cookie));
    // A blank name (an account from elsewhere) shows as the email.
    expect(await me.json()).toMatchObject({ principal: { displayName: "nobody@example.test" }, rules: [] });
    expect((await request("/api/v1/plugins", asUser(cookie))).status).toBe(403);
    expect((await request("/api/v1/plugins/alpha/enable", asUser(cookie, { method: "POST" }))).status).toBe(403);
  });

  test("an expired session is anonymous", async () => {
    const cookie = await signIn("operator@example.test", password);
    expect((await request("/api/v1/plugins", asUser(cookie))).status).toBe(200);
    const token = decodeURIComponent(cookie.split(";")[0]?.split("=")[1] ?? "").split(".")[0] ?? "";
    const updated = await sql`
      update ntplatform_auth.session set expires_at = now() - interval '1 minute' where token = ${token}`;
    expect(updated.count).toBe(1);
    expect(await (await request("/api/v1/me", asUser(cookie))).json()).toMatchObject({ principal: null });
    expect((await request("/api/v1/plugins", asUser(cookie))).status).toBe(403);
  });

  test("a cookie sent from another origin, or with none, changes nothing (CSRF)", async () => {
    const cookie = await signIn("operator@example.test", password);
    const forged = await Promise.all(
      ["http://evil.test", "null", null].map(origin =>
        request("/api/v1/plugins/alpha/disable", asUser(cookie, { method: "POST", origin }))
      )
    );
    expect(forged.map(response => response.status)).toEqual([403, 403, 403]);
    expect((await runtime.runPromise(PluginManager.use(manager => manager.status("alpha")))).state).toBe("enabled");
    // A safe request needs no origin: browsers do not let another site read its answer.
    expect((await request("/api/v1/plugins", asUser(cookie, { origin: null }))).status).toBe(200);
    // Better Auth refuses its own state-changing endpoints alike.
    const signOut = await request("/api/auth/sign-out", asUser(cookie, { method: "POST", origin: "http://evil.test" }));
    expect(signOut.status).toBe(403);
    expect(await signOut.json()).toMatchObject({ code: "INVALID_ORIGIN" });
    expect((await request("/api/v1/plugins", asUser(cookie))).status).toBe(200);
  });

  test("signing out ends the session", async () => {
    const cookie = await signIn("operator@example.test", password);
    const signOut = await request("/api/auth/sign-out", asUser(cookie, { method: "POST" }));
    expect(signOut.status).toBe(200);
    // The cookie is cleared, and the session behind it is gone from the database.
    expect(signOut.headers.getSetCookie().find(line => line.startsWith("ntplatform.session_token="))).toContain(
      "Max-Age=0"
    );
    expect(await (await request("/api/v1/me", asUser(cookie))).json()).toMatchObject({ principal: null });
  });

  test("sign-up is closed unless the host opens it", async () => {
    const body = JSON.stringify({ email: "new@example.test", password, name: "New" });
    const init = { method: "POST", headers: { origin: dashboard, "content-type": "application/json" }, body };
    const closed = await request("/api/auth/sign-up/email", init);
    expect(closed.status).toBeGreaterThanOrEqual(400);
    expect(await closed.json()).toMatchObject({ code: "EMAIL_PASSWORD_SIGN_UP_DISABLED" });
    const open = await signUpRequest("/api/auth/sign-up/email", init);
    expect(open.status).toBe(200);
    // A new account holds no role.
    expect(await backend.rolesOfUser("new@example.test")).toEqual([]);
    expect((await request("/api/v1/plugins", asUser(sessionCookieOf(open)))).status).toBe(403);
  });
});
