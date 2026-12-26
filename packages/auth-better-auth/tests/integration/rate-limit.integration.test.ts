import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { testDatabaseUrl } from "@neotamia/ntplatform-database/test-support";
import postgres from "postgres";
import { createBetterAuthBackend, migrateAuth, type BetterAuthBackend } from "@/index";

// Runs under NODE_ENV=production (`bun run test:integration` runs this file a second time with it),
// where Better Auth stops pretending every client is 127.0.0.1.
const production = process.env.NODE_ENV === "production";
const api = "https://api.ntplatform.test";
const secret = "rate-limit-secret-that-is-long-enough-0123456789";
const admin = { email: "admin@example.test", password: "admin-password-for-tests" };

let direct: BetterAuthBackend;
let proxied: BetterAuthBackend;
let sql: postgres.Sql;

/** A sign-in through the backend's route, as the host hands it a request from `socketAddress`. */
async function signIn(
  backend: BetterAuthBackend,
  socketAddress: string | undefined,
  password: string,
  headers: Record<string, string> = {}
) {
  const [route] = backend.routes;
  if (!route) throw new Error("the backend mounts no route");
  const request = new Request(`${api}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { origin: api, "content-type": "application/json", ...headers },
    body: JSON.stringify({ email: admin.email, password }),
  });
  const response = await route.handle(request, { requestId: "request", socketAddress });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** Status of each of `count` sign-ins, one after the other. */
async function attempts(count: number, attempt: (index: number) => Promise<{ status: number }>) {
  const statuses: number[] = [];
  for (let index = 0; index < count; index++) {
    // One after the other: the counter decides on each attempt in turn.
    // oxlint-disable-next-line no-await-in-loop
    statuses.push((await attempt(index)).status);
  }
  return statuses;
}

describe.skipIf(!production)("rate limiting, under NODE_ENV=production", () => {
  beforeAll(async () => {
    const databaseUrl = testDatabaseUrl();
    sql = postgres(databaseUrl, { max: 1, onnotice: () => {} });
    await sql`drop schema if exists ntplatform_auth cascade`;
    await sql`drop table if exists ntplatform_migrations.ntplatform_auth`;
    await migrateAuth(databaseUrl);
    const common = { databaseUrl, secret, baseURL: api, trustedOrigins: [] };
    direct = createBetterAuthBackend({ ...common, clientAddress: { trustedProxies: "none" } });
    proxied = createBetterAuthBackend({ ...common, clientAddress: { trustedProxies: ["10.0.0.0/8"] } });
    await direct.createFirstAdmin({ ...admin, name: "Admin" });
  });

  afterAll(async () => {
    await direct?.close();
    await proxied?.close();
    await sql?.end();
  });

  test("a stranger's failed sign-ins lock out the stranger, not the administrator", async () => {
    const stranger = await attempts(4, () => signIn(direct, "198.51.100.66", "not-the-password"));
    expect(stranger).toEqual([401, 401, 401, 429]);
    expect((await signIn(direct, "198.51.100.66", "not-the-password")).body).toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
    expect((await signIn(direct, "198.51.100.10", admin.password)).status).toBe(200);
    // Counted in the database, which every replica shares.
    const [row] = await sql`select count from ntplatform_auth.rate_limit where key like '198.51.100.66|%'`;
    expect(row?.count).toBe(3);
  });

  test("without a trusted proxy, a forwarding header changes nothing", async () => {
    const rotating = await attempts(4, index =>
      signIn(direct, "198.51.100.77", "not-the-password", { "x-forwarded-for": `203.0.113.${index + 1}` })
    );
    expect(rotating).toEqual([401, 401, 401, 429]);
  });

  test("behind a trusted proxy, each client has its own counter", async () => {
    // The proxy (10.0.0.1) appended the client it saw; a second proxy (10.0.0.2) did the same.
    const client = await attempts(4, () =>
      signIn(proxied, "10.0.0.1", "not-the-password", { "x-forwarded-for": "203.0.113.9, 10.0.0.2" })
    );
    expect(client).toEqual([401, 401, 401, 429]);
    const other = await signIn(proxied, "10.0.0.1", admin.password, { "x-forwarded-for": "203.0.113.10, 10.0.0.2" });
    expect(other.status).toBe(200);
  });

  test("behind a trusted proxy, a client cannot rotate the hops it writes itself", async () => {
    const rotating = await attempts(4, index =>
      signIn(proxied, "10.0.0.1", "not-the-password", { "x-forwarded-for": `192.0.2.${index + 1}, 198.51.100.7` })
    );
    expect(rotating).toEqual([401, 401, 401, 429]);
  });

  test("password changes are limited like sign-ins", async () => {
    const [route] = direct.routes;
    if (!route) throw new Error("the backend mounts no route");
    const socketAddress = "198.51.100.99";
    const signedIn = await route.handle(
      new Request(`${api}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { origin: api, "content-type": "application/json" },
        body: JSON.stringify(admin),
      }),
      { requestId: "request", socketAddress }
    );
    const cookie = (signedIn.headers.getSetCookie()[0] ?? "").split(";")[0] ?? "";
    const statuses = await attempts(4, async () =>
      route.handle(
        new Request(`${api}/api/auth/change-password`, {
          method: "POST",
          headers: { cookie, origin: api, "content-type": "application/json" },
          body: JSON.stringify({ currentPassword: "not-the-password", newPassword: "another-long-password" }),
        }),
        { requestId: "request", socketAddress }
      )
    );
    expect(statuses).toEqual([400, 400, 400, 429]);
  });

  test("sign-ins spread over many addresses are still limited per account, and a success clears the count", async () => {
    await direct.createUser({ email: "spread@example.test", name: "Spread", password: admin.password });
    const signInAs = (socketAddress: string, password: string) =>
      direct.routes[0]!.handle(
        new Request(`${api}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { origin: api, "content-type": "application/json" },
          body: JSON.stringify({ email: "Spread@Example.test", password }),
        }),
        { requestId: "request", socketAddress }
      );
    // Nine failures from nine addresses, then a success: the count starts again.
    const failures = await attempts(9, index => signInAs(`192.0.2.${index + 10}`, "not-the-password"));
    expect(failures).toEqual(Array.from({ length: 9 }, () => 401));
    expect((await signInAs("192.0.2.30", admin.password)).status).toBe(200);
    // Ten more failures pass the account's limit only on the eleventh attempt.
    const again = await attempts(11, index => signInAs(`192.0.2.${index + 40}`, "not-the-password"));
    expect(again).toEqual([...Array.from({ length: 10 }, () => 401), 429]);
    // Locked for the window, even with the right password from yet another address.
    expect((await signInAs("192.0.2.99", admin.password)).status).toBe(429);
  });

  test("password changes are limited per user too, whatever the address", async () => {
    await direct.createUser({ email: "changer@example.test", name: "Changer", password: admin.password });
    const [route] = direct.routes;
    if (!route) throw new Error("the backend mounts no route");
    const signedIn = await route.handle(
      new Request(`${api}/api/auth/sign-in/email`, {
        method: "POST",
        headers: { origin: api, "content-type": "application/json" },
        body: JSON.stringify({ email: "changer@example.test", password: admin.password }),
      }),
      { requestId: "request", socketAddress: "198.51.100.120" }
    );
    const cookie = (signedIn.headers.getSetCookie()[0] ?? "").split(";")[0] ?? "";
    const statuses = await attempts(6, index =>
      route.handle(
        new Request(`${api}/api/auth/change-password`, {
          method: "POST",
          headers: { cookie, origin: api, "content-type": "application/json" },
          body: JSON.stringify({ currentPassword: "not-the-password", newPassword: "another-long-password" }),
        }),
        { requestId: "request", socketAddress: `198.51.100.${130 + index}` }
      )
    );
    expect(statuses).toEqual([400, 400, 400, 400, 400, 429]);
  });

  test("a request whose client address cannot be known is refused, never counted with others", async () => {
    const unknown = await signIn(direct, undefined, admin.password);
    expect(unknown).toEqual({
      status: 503,
      body: {
        type: "client-address-unknown",
        code: "CLIENT_ADDRESS_UNKNOWN",
        title: "Client address unknown",
        status: 503,
        requestId: "request",
      },
    });
    // A client cannot hand Better Auth an address of its choice either.
    const forged = await attempts(4, index =>
      signIn(direct, "198.51.100.88", "not-the-password", { "x-ntplatform-client-address": `192.0.2.${index}` })
    );
    expect(forged).toEqual([401, 401, 401, 429]);
  });
});
