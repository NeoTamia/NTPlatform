import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { PluginManager } from "@neotamia/ntplatform-core";
import { testDatabaseUrl } from "@neotamia/ntplatform-database/test-support";
import { RequestAbilities, createHttpApp, makePluginRoutes } from "@neotamia/ntplatform-http";
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { defineRoles } from "@neotamia/ntplatform-sdk/abilities";
import { Http } from "@neotamia/ntplatform-sdk/http";
import { Context, Effect, Layer, ManagedRuntime } from "effect";
import postgres from "postgres";
import { AuthAdminError, createBetterAuthBackend, migrateAuth, type BetterAuthBackend } from "@/index";

declare module "@neotamia/ntplatform-sdk/abilities" {
  interface Subjects {
    /** The subject of the `notes` fixture plugin. */
    Note: { readonly actions: "read"; readonly instance: { readonly id: string } };
  }
}

const api = "http://api.ntplatform.test";
const dashboard = "http://web.ntplatform.test";
const secret = "integration-secret-that-is-long-enough-0123456789";
const adminPassword = "admin-password-for-tests";
const password = "operator-password-for-tests";

/** Plugin `alpha` offers an operator role on itself; `bravo` none; `notes` owns `Note` and offers a role on it. */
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
const notes = definePlugin({
  id: "notes",
  name: "Notes",
  subjects: ["Note"],
  roles: defineRoles([{ id: "reader", name: "Note reader", rules: [{ action: "read", subject: "Note" }] }]),
});

let backend: BetterAuthBackend;
let signUpBackend: BetterAuthBackend;
let runtime: ManagedRuntime.ManagedRuntime<PluginManager | never, never>;
let request: (path: string, init?: RequestInit) => Promise<Response>;
let signUpRequest: (path: string, init?: RequestInit) => Promise<Response>;
let sql: postgres.Sql;
/** What the backends logged: events only. */
const events: string[] = [];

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

/** The session token a session cookie carries (before its signature). */
const tokenOf = (cookie: string) => decodeURIComponent(cookie.split(";")[0]?.split("=")[1] ?? "").split(".")[0] ?? "";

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
  const common = {
    clientAddress: { trustedProxies: "none" },
    rateLimit: false,
    log: (_level: string, event: string) => void events.push(event),
  } as const;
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
        for (const plugin of [alpha, bravo, notes]) yield* manager.register(plugin);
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

  test("the first administrator is all or nothing, and possible again once nobody holds the role", async () => {
    await backend.revokeRole("admin@example.test", "platform-admin");
    // A failure once the account exists (the role refused, as a crash would) leaves no account.
    await sql`create function ntplatform_auth.refuse_role() returns trigger language plpgsql as $$
      begin raise exception 'refused'; end $$`;
    await sql`create trigger refuse_role before insert on ntplatform_auth.user_role
      for each row execute function ntplatform_auth.refuse_role()`;
    try {
      const failed = backend.createFirstAdmin({
        email: "rescue@example.test",
        name: "Rescue",
        password: adminPassword,
      });
      await expect(failed).rejects.toThrow();
      expect(await sql`select id from ntplatform_auth.user where email = 'rescue@example.test'`).toHaveLength(0);
    } finally {
      await sql`drop trigger refuse_role on ntplatform_auth.user_role`;
      await sql`drop function ntplatform_auth.refuse_role()`;
    }
    // Nobody holds the role: an operator locked out can create an administrator again.
    await backend.createFirstAdmin({ email: "rescue@example.test", name: "Rescue", password: adminPassword });
    expect(await backend.rolesOfUser("rescue@example.test")).toEqual(["platform-admin"]);
    await backend.grantRole("admin@example.test", "platform-admin");
    await backend.revokeRole("rescue@example.test", "platform-admin");
  });

  test("createUser is all or nothing, and the same email can be retried", async () => {
    const input = { email: "partial@example.test", name: "Partial", password: adminPassword };
    await sql`create function ntplatform_auth.refuse_account() returns trigger language plpgsql as $$
      begin raise exception 'refused'; end $$`;
    try {
      await sql`create trigger refuse_account before insert on ntplatform_auth.account
        for each row execute function ntplatform_auth.refuse_account()`;
      let failure: unknown;
      try {
        await backend.createUser(input);
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(Error);
      // Drizzle wraps the driver's error: the trigger's refusal is read through the cause chain,
      // so this can only pass because the trigger refused the insert.
      let refused = false;
      for (let current: unknown = failure, depth = 0; current instanceof Error && depth < 5; depth++) {
        if (current.message.includes("refused")) refused = true;
        current = current.cause;
      }
      expect(refused).toBe(true);
      expect(await sql`select id from ntplatform_auth.user where email = ${input.email}`).toHaveLength(0);
    } finally {
      await sql`drop trigger if exists refuse_account on ntplatform_auth.account`;
      await sql`drop function if exists ntplatform_auth.refuse_account()`;
    }
    await backend.createUser(input);
    expect(
      await sql`select a.id from ntplatform_auth.account a
        join ntplatform_auth.user u on u.id = a.user_id where u.email = ${input.email}`
    ).toHaveLength(1);
    await sql`delete from ntplatform_auth.user where email = ${input.email}`;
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

  test("over HTTPS, the session cookie is `__Host-`: Secure, Path=/ and no Domain", async () => {
    const origin = "https://web.ntplatform.test";
    const secure = createBetterAuthBackend({
      databaseUrl: testDatabaseUrl(),
      secret,
      baseURL: "https://api.ntplatform.test",
      trustedOrigins: [origin],
      clientAddress: { trustedProxies: "none" },
      rateLimit: false,
    });
    try {
      const [route] = secure.routes;
      if (!route) throw new Error("the backend mounts no route");
      const signInRequest = new Request("https://api.ntplatform.test/api/auth/sign-in/email", {
        method: "POST",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify({ email: "admin@example.test", password: adminPassword }),
      });
      const response = await route.handle(signInRequest, { requestId: "request", socketAddress: "127.0.0.1" });
      expect(response.status).toBe(200);
      const line = response.headers.getSetCookie().find(each => each.startsWith("__Host-ntplatform.session_token="));
      expect(line).toBeDefined();
      expect(line).toContain("Secure");
      expect(line).toContain("Path=/");
      expect(line?.toLowerCase()).not.toContain("domain=");
      const cookie = line?.split(";")[0] ?? "";
      const caller = await Effect.runPromise(
        RequestAbilities.use(port =>
          port.forRequest(new Request("https://api.ntplatform.test/api/v1/me", { headers: { cookie } }))
        ).pipe(Effect.provide(secure.abilities))
      );
      expect(caller.principal).toMatchObject({ email: "admin@example.test" });
    } finally {
      await secure.close();
    }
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

  test("stores the roles plugins declare, from their code, and refuses one on another plugin's subject", async () => {
    const declared = await runtime.runPromise(PluginManager.use(manager => manager.declarations));
    // The manager refuses such a plugin; the backend checks again whatever it is handed.
    const evil = {
      subjects: [],
      roles: [{ id: "steal", name: "Steal", rules: [{ action: "manage", subject: "Note" }] }],
    };
    const sync = await backend.syncPluginRoles(new Map([...declared, ["evil", evil]]));
    expect(sync).toEqual({
      created: ["alpha:operator", "notes:reader"],
      updated: [],
      refused: [
        { id: "evil:steal", reason: 'rule 1 of the role "steal" names "Note", which is not a subject of "evil"' },
      ],
      retired: [],
    });
    // Nothing changed in the plugins' code: nothing is rewritten.
    expect(await backend.syncPluginRoles(declared)).toMatchObject({ created: [], updated: [] });
    const roles = await backend.listRoles();
    expect(roles.map(role => role.id)).toEqual(["alpha:operator", "notes:reader", "platform-admin"]);
    expect(roles[0]).toMatchObject({ pluginId: "alpha", name: "Alpha operator" });
  });

  test("the first plugin to claim a subject owns it: a later claimant, or a contested subject, grants nothing", async () => {
    const declared = await runtime.runPromise(PluginManager.use(manager => manager.declarations));
    // Recorded at the first sync, and read before plugins load (`subjectOwnerOf`).
    expect(backend.subjectOwnerOf("Note")).toBe("notes");
    await backend.loadSubjectOwners();
    expect(backend.subjectOwnerOf("Note")).toBe("notes");
    const thief = {
      subjects: ["Note"],
      roles: [{ id: "steal", name: "Steal", rules: [{ action: "manage", subject: "Note" }] }],
    };
    // A holder of `notes:reader`, to check that the refused claimant changes nothing for them.
    await backend.createUser({ email: "holder@example.test", name: "Holder", password });
    await backend.grantRole("holder@example.test", "notes:reader");
    const holder = await signIn("holder@example.test", password);
    const rulesBefore = await (await request("/api/v1/me", asUser(holder))).json();
    // Refused, even reported as contested: the record names `notes`, whose role and rights stay.
    const stolen = await backend.syncPluginRoles(new Map([...declared, ["thief", thief]]), new Set(["Note"]));
    expect(stolen.refused).toContainEqual({ id: "thief:steal", reason: '"Note" belongs to "notes"' });
    expect(stolen.created).not.toContain("thief:steal");
    expect(stolen.updated).toEqual([]);
    expect(stolen.retired).toEqual([]);
    expect(await (await request("/api/v1/me", asUser(holder))).json()).toEqual(rulesBefore);
    expect(rulesBefore).toMatchObject({ rules: [{ action: "read", subject: "Note" }] });
    // Two plugins claimed `Draft` and nothing records an owner: neither may grant it.
    const drafts = {
      subjects: ["Draft"],
      roles: [{ id: "writer", name: "Writer", rules: [{ action: "read", subject: "Draft" }] }],
    };
    const contested = await backend.syncPluginRoles(new Map([...declared, ["drafts", drafts]]), new Set(["Draft"]));
    expect(contested.refused).toContainEqual({ id: "drafts:writer", reason: '"Draft" is claimed by several plugins' });
    expect(backend.subjectOwnerOf("Draft")).toBeUndefined();
    // The other claimant gone, the survivor owns `Draft` and its role is stored.
    const survivor = await backend.syncPluginRoles(new Map([...declared, ["drafts", drafts]]), new Set());
    expect(survivor.created).toContain("drafts:writer");
    expect(backend.subjectOwnerOf("Draft")).toBe("drafts");
    await backend.syncPluginRoles(declared);
  });

  test("a plugin's role follows its code, and grants nothing once no plugin declares it", async () => {
    await backend.createUser({ email: "reader@example.test", name: "Reader", password });
    await backend.grantRole("reader@example.test", "notes:reader");
    const declared = await runtime.runPromise(PluginManager.use(manager => manager.declarations));
    // An operator's edit of a plugin's role is undone: the plugin owns it.
    await sql`update ntplatform_auth.role set rules = '[{"action":"manage","subject":"all"}]' where id = 'notes:reader'`;
    expect((await backend.syncPluginRoles(declared)).updated).toEqual(["notes:reader"]);
    const [restored] = await sql`select rules from ntplatform_auth.role where id = 'notes:reader'`;
    expect(restored?.rules).toEqual([{ action: "read", subject: "Note" }]);
    // `notes` uninstalled: its role stays assigned and grants nothing (another plugin may claim `Note`).
    const without = new Map([...declared].filter(([id]) => id !== "notes"));
    expect((await backend.syncPluginRoles(without)).retired).toEqual(["notes:reader"]);
    const cookie = await signIn("reader@example.test", password);
    expect(await (await request("/api/v1/me", asUser(cookie))).json()).toMatchObject({ rules: [] });
    expect((await backend.syncPluginRoles(declared)).updated).toContain("notes:reader");
    expect(await (await request("/api/v1/me", asUser(cookie))).json()).toMatchObject({
      rules: [{ action: "read", subject: "Note" }],
    });
  });

  test("no role, a plugin's or an operator's, restricts the administrator", async () => {
    await backend.defineRole({
      id: "zz-deny-plugins",
      name: "Deny plugins",
      rules: [{ action: "manage", subject: "Plugin", inverted: true }],
    });
    await backend.grantRole("admin@example.test", "zz-deny-plugins");
    await backend.grantRole("admin@example.test", "alpha:operator");
    const cookie = await signIn("admin@example.test", adminPassword);
    expect((await request("/api/v1/plugins/bravo/enable", asUser(cookie, { method: "POST" }))).status).toBe(200);
    expect((await request("/api/v1/plugins/bravo/disable", asUser(cookie, { method: "POST" }))).status).toBe(200);
    await backend.revokeRole("admin@example.test", "zz-deny-plugins");
    // Operators cannot take a plugin's id space.
    const taken = backend.defineRole({ id: "alpha:operator", name: "Mine", rules: [] });
    await expect(taken).rejects.toMatchObject({ code: "INVALID_INPUT" });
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

  test("keeps a user's role rules a few seconds, and forgets them when this instance changes a role", async () => {
    const cached = createBetterAuthBackend({
      databaseUrl: testDatabaseUrl(),
      secret,
      baseURL: api,
      trustedOrigins: [dashboard],
      clientAddress: { trustedProxies: "none" },
      rateLimit: false,
      rolesCacheSeconds: 1,
    });
    const rulesOf = (cookie: string) =>
      Effect.runPromise(
        RequestAbilities.use(port => port.forRequest(new Request(`${api}/api/v1/me`, { headers: { cookie } }))).pipe(
          Effect.provide(cached.abilities)
        )
      ).then(caller => caller.ability.rules);
    try {
      const cookie = await signIn("operator@example.test", password);
      const granted = await rulesOf(cookie);
      expect(granted.length).toBeGreaterThan(0);
      // Taken away elsewhere (another replica, the CLI): still granted here within the delay.
      await sql`delete from ntplatform_auth.user_role where role_id = 'alpha:operator'
        and user_id = (select id from ntplatform_auth.user where email = 'operator@example.test')`;
      expect(await rulesOf(cookie)).toEqual(granted);
      await Bun.sleep(1_100);
      expect(await rulesOf(cookie)).toEqual([]);
      // Given back by this instance: at once.
      await cached.grantRole("operator@example.test", "alpha:operator");
      expect(await rulesOf(cookie)).toEqual(granted);
    } finally {
      await cached.close();
    }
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
    // Logged as an event, without the origin it named.
    expect(events).toContain("auth.origin_refused");
    expect(events.some(event => event.includes("evil"))).toBe(false);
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

  test("an operator disables an account, ends its sessions and sets its password", async () => {
    await backend.createUser({ email: "leaver@example.test", name: "Leaver", password });
    const first = await signIn("leaver@example.test", password);
    const second = await signIn("leaver@example.test", password);
    expect(await backend.revokeSessions("leaver@example.test")).toBe(2);
    for (const cookie of [first, second]) {
      // oxlint-disable-next-line no-await-in-loop
      expect(await (await request("/api/v1/me", asUser(cookie))).json()).toMatchObject({ principal: null });
    }
    const kept = await signIn("leaver@example.test", password);
    await backend.disableUser("leaver@example.test");
    expect(await (await request("/api/v1/me", asUser(kept))).json()).toMatchObject({ principal: null });
    const refused = await request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { origin: dashboard, "content-type": "application/json" },
      body: JSON.stringify({ email: "leaver@example.test", password }),
    });
    expect(refused.status).toBe(401);
    expect(refused.headers.getSetCookie()).toEqual([]);
    await backend.enableUser("leaver@example.test");
    const back = await signIn("leaver@example.test", password);
    const fresh = "a-brand-new-password-for-tests";
    await backend.setPassword("leaver@example.test", fresh);
    expect(await (await request("/api/v1/me", asUser(back))).json()).toMatchObject({ principal: null });
    const old = await request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { origin: dashboard, "content-type": "application/json" },
      body: JSON.stringify({ email: "leaver@example.test", password }),
    });
    expect(old.status).toBe(401);
    await signIn("leaver@example.test", fresh);
    await expect(backend.setPassword("leaver@example.test", "short")).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  test("a signed-in user changes their own password, which signs every other session out", async () => {
    await backend.createUser({ email: "changer@example.test", name: "Changer", password });
    const here = await signIn("changer@example.test", password);
    const elsewhere = await signIn("changer@example.test", password);
    const fresh = "a-new-password-chosen-by-the-user";
    const change = (cookie: string, body: Record<string, unknown>, origin = dashboard) =>
      request("/api/auth/change-password", {
        method: "POST",
        headers: { cookie, origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    // Without the current password, with a wrong one, or too short: refused.
    expect((await change(here, { newPassword: fresh })).status).toBe(400);
    const wrong = await change(here, { currentPassword: "not-the-password", newPassword: fresh });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toMatchObject({ code: "INVALID_PASSWORD" });
    const short = await change(here, { currentPassword: password, newPassword: "too-short" });
    expect(await short.json()).toMatchObject({ code: "PASSWORD_TOO_SHORT" });
    // From another origin: refused before anything (CSRF).
    const forged = await change(here, { currentPassword: password, newPassword: fresh }, "http://evil.test");
    expect(forged.status).toBe(403);
    expect(await forged.json()).toMatchObject({ code: "INVALID_ORIGIN" });
    // The client asks to keep its other sessions: the backend signs them out anyway.
    const changed = await change(here, { currentPassword: password, newPassword: fresh, revokeOtherSessions: false });
    expect(changed.status).toBe(200);
    for (const cookie of [here, elsewhere]) {
      // oxlint-disable-next-line no-await-in-loop
      expect(await (await request("/api/v1/me", asUser(cookie))).json()).toMatchObject({ principal: null });
    }
    // The device that changed it gets a new session.
    const renewed = sessionCookieOf(changed);
    expect(await (await request("/api/v1/me", asUser(renewed))).json()).toMatchObject({
      principal: { email: "changer@example.test" },
    });
    await signIn("changer@example.test", fresh);
    const old = await request("/api/auth/sign-in/email", {
      method: "POST",
      headers: { origin: dashboard, "content-type": "application/json" },
      body: JSON.stringify({ email: "changer@example.test", password }),
    });
    expect(old.status).toBe(401);
    // Logged as events only: no password, no error text.
    expect(events.some(event => event.includes(password) || event.includes(fresh) || event.includes(" "))).toBe(false);
  });

  test("closes the routes the backend does not offer", async () => {
    const cookie = await signIn("operator@example.test", password);
    const update = await request("/api/auth/update-user", {
      method: "POST",
      headers: { cookie, origin: dashboard, "content-type": "application/json" },
      body: JSON.stringify({ name: "Renamed" }),
    });
    expect(update.status).toBe(404);
    expect(await update.json()).toMatchObject({ code: "NOT_FOUND" });
    // Nothing creates a reset token any more (above), so the reset link itself has nothing to check.
    expect((await request("/api/auth/verify-email?token=x")).status).toBe(404);
    const reset = await request("/api/auth/request-password-reset", {
      method: "POST",
      headers: { origin: dashboard, "content-type": "application/json" },
      body: JSON.stringify({ email: "operator@example.test" }),
    });
    expect(reset.status).toBe(404);
  });

  test("a session inserted after its account was disabled cannot act", async () => {
    await backend.createUser({ email: "racer@example.test", name: "Racer", password });
    const cookie = await signIn("racer@example.test", password);
    const token = decodeURIComponent(cookie.split(";")[0]?.split("=")[1] ?? "").split(".")[0] ?? "";
    // A sign-in checked the account just before the operator disabled it, and inserts its
    // session just after the sessions were deleted: simulated by putting the row back.
    const [row] = await sql`select * from ntplatform_auth.session where token = ${token}`;
    await backend.disableUser("racer@example.test");
    await sql`insert into ntplatform_auth.session ${sql(row ?? {})}`;
    expect(await (await request("/api/v1/me", asUser(cookie))).json()).toMatchObject({ principal: null });
    expect((await request("/api/v1/plugins", asUser(cookie))).status).toBe(403);
    // Nor does the dashboard take it for a signed-in user.
    const answer = await request("/api/auth/get-session", asUser(cookie));
    expect(await answer.json()).toBeNull();
    await backend.enableUser("racer@example.test");
  });

  test("a session whose account is disabled while it is created is deleted", async () => {
    await backend.createUser({ email: "late@example.test", name: "Late", password });
    // The operator disables the account between the hook's check and the insert: a trigger does
    // it while the row goes in.
    await sql`create function ntplatform_auth.disable_on_insert() returns trigger language plpgsql as $$
      begin update ntplatform_auth.user set disabled_at = now() where id = new.user_id; return new; end $$`;
    await sql`create trigger disable_on_insert before insert on ntplatform_auth.session
      for each row execute function ntplatform_auth.disable_on_insert()`;
    try {
      const response = await request("/api/auth/sign-in/email", {
        method: "POST",
        headers: { origin: dashboard, "content-type": "application/json" },
        body: JSON.stringify({ email: "late@example.test", password }),
      });
      const sessions = await sql`select s.id from ntplatform_auth.session s join ntplatform_auth.user u
        on u.id = s.user_id where u.email = 'late@example.test'`;
      expect(sessions).toHaveLength(0);
      if (response.status === 200) {
        const me = await request("/api/v1/me", asUser(sessionCookieOf(response)));
        expect(await me.json()).toMatchObject({ principal: null });
      }
    } finally {
      await sql`drop trigger disable_on_insert on ntplatform_auth.session`;
      await sql`drop function ntplatform_auth.disable_on_insert()`;
    }
  });

  test("a session inserted with old credentials after they changed cannot act", async () => {
    await backend.createUser({ email: "versions@example.test", name: "Versions", password });
    /** Runs `change` while a sign-in checked against the old credentials inserts its session after it. */
    const raced = async (change: () => Promise<unknown>) => {
      const cookie = await signIn("versions@example.test", current);
      const [row] = await sql`select * from ntplatform_auth.session where token = ${tokenOf(cookie)}`;
      await change();
      await sql`insert into ntplatform_auth.session ${sql(row ?? {})} on conflict (id) do nothing`;
      return cookie;
    };
    let current = password;
    const stale = async (cookie: string) =>
      (await (await request("/api/v1/me", asUser(cookie))).json()) as Record<string, unknown>;

    const afterRevoke = await raced(() => backend.revokeSessions("versions@example.test"));
    expect(await stale(afterRevoke)).toMatchObject({ principal: null });
    expect(await (await request("/api/auth/get-session", asUser(afterRevoke))).json()).toBeNull();

    const next = "versions-second-password";
    const afterSetPassword = await raced(() => backend.setPassword("versions@example.test", next));
    current = next;
    expect(await stale(afterSetPassword)).toMatchObject({ principal: null });

    // A password changed by the user: the device that changed it keeps its new session.
    const changer = await signIn("versions@example.test", current);
    let renewed = "";
    const afterChange = await raced(async () => {
      const changed = await request("/api/auth/change-password", {
        method: "POST",
        headers: { cookie: changer, origin: dashboard, "content-type": "application/json" },
        body: JSON.stringify({ currentPassword: current, newPassword: "versions-third-password" }),
      });
      expect(changed.status).toBe(200);
      renewed = sessionCookieOf(changed);
    });
    expect(await stale(afterChange)).toMatchObject({ principal: null });
    expect(await stale(renewed)).toMatchObject({ principal: { email: "versions@example.test" } });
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
