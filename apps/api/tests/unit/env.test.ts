import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { authMethods, loadApiEnv } from "@/env";

const keys = [
  "DATABASE_URL",
  "ADMIN_TOKEN",
  "ADMIN_TOKEN_FILE",
  "CORS_ORIGINS",
  "NOOK_URL",
  "NODE_ENV",
  "PLUGINS_DIR",
  "PLUGINS_ALLOW_IDS",
  "PLUGINS_ALLOW_PATHS",
  "PLUGINS_WATCH",
  "PLUGINS_RETRY_SECONDS",
  "AUTH_BACKEND",
  "BETTER_AUTH_SECRET",
  "BETTER_AUTH_SECRET_FILE",
  "BETTER_AUTH_URL",
  "AUTH_SIGN_UP",
  "AUTH_TRUSTED_PROXIES",
  "AUTH_CLIENT_IP_HEADER",
  "AUTH_RATE_LIMIT",
] as const;
const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));

function setEnv(values: Partial<Record<(typeof keys)[number], string>>) {
  for (const key of keys) delete process.env[key];
  Object.assign(process.env, { DATABASE_URL: "postgres://app:app@localhost:5432/app" }, values);
}

afterEach(() => {
  for (const key of keys) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("authentication backend", () => {
  const secret = "a-better-auth-secret-of-32-chars!";

  test("is the admin token unless Better Auth is chosen", async () => {
    setEnv({});
    expect((await loadApiEnv()).auth).toEqual({ backend: "token" });
    setEnv({ AUTH_BACKEND: "ntauth" });
    await expect(loadApiEnv()).rejects.toThrow("AUTH_BACKEND must be token or better-auth");
  });

  test("Better Auth needs a long secret and the API's public origin", async () => {
    setEnv({ AUTH_BACKEND: "better-auth", BETTER_AUTH_SECRET: secret, BETTER_AUTH_URL: "https://api.example.com/" });
    expect((await loadApiEnv()).auth).toEqual({
      backend: "better-auth",
      secret,
      url: "https://api.example.com",
      allowSignUp: false,
      trustedProxies: "none",
      clientAddressHeader: "x-forwarded-for",
      rateLimit: false,
    });
    setEnv({ AUTH_BACKEND: "better-auth", BETTER_AUTH_SECRET: "short", BETTER_AUTH_URL: "https://api.example.com" });
    await expect(loadApiEnv()).rejects.toThrow("BETTER_AUTH_SECRET");
    // A long run of slashes: checked in linear time (no backtracking pattern on the value).
    const slashes = `https://api.example.com${"/".repeat(200_000)}x`;
    for (const url of [
      "https://api.example.com/v1",
      "https://api.example.com/?a=1",
      "https://user@api.example.com",
      slashes,
    ]) {
      setEnv({ AUTH_BACKEND: "better-auth", BETTER_AUTH_SECRET: secret, BETTER_AUTH_URL: url });
      // One case at a time: each one sets the process environment.
      // oxlint-disable-next-line no-await-in-loop
      await expect(loadApiEnv()).rejects.toThrow("BETTER_AUTH_URL must be the API's public origin");
    }
  });

  test("Better Auth over plain HTTP only on the machine itself", async () => {
    for (const url of ["http://localhost:8080", "http://127.0.0.1:3111", "http://api.ntplatform.localhost"]) {
      setEnv({ AUTH_BACKEND: "better-auth", BETTER_AUTH_SECRET: secret, BETTER_AUTH_URL: url, AUTH_SIGN_UP: "true" });
      // One case at a time: each one sets the process environment.
      // oxlint-disable-next-line no-await-in-loop
      expect((await loadApiEnv()).auth).toMatchObject({ url, allowSignUp: true });
    }
    setEnv({ AUTH_BACKEND: "better-auth", BETTER_AUTH_SECRET: secret, BETTER_AUTH_URL: "http://api.example.com" });
    await expect(loadApiEnv()).rejects.toThrow("BETTER_AUTH_URL must use https outside localhost");
  });

  test("in production, rate limits by client address and needs to know the proxies", async () => {
    const base = {
      AUTH_BACKEND: "better-auth",
      BETTER_AUTH_SECRET: secret,
      BETTER_AUTH_URL: "https://api.example.com",
    };
    setEnv({ ...base, NODE_ENV: "production" });
    await expect(loadApiEnv()).rejects.toThrow("AUTH_TRUSTED_PROXIES is required in production");
    setEnv({ ...base, NODE_ENV: "production", AUTH_TRUSTED_PROXIES: "none" });
    expect((await loadApiEnv()).auth).toMatchObject({ trustedProxies: "none", rateLimit: true });
    setEnv({
      ...base,
      NODE_ENV: "production",
      AUTH_TRUSTED_PROXIES: "10.0.0.0/8, 172.16.0.1",
      AUTH_CLIENT_IP_HEADER: "X-Real-IP",
    });
    expect((await loadApiEnv()).auth).toMatchObject({
      trustedProxies: ["10.0.0.0/8", "172.16.0.1"],
      clientAddressHeader: "x-real-ip",
      rateLimit: true,
    });
    setEnv({ ...base, AUTH_CLIENT_IP_HEADER: "x forwarded" });
    await expect(loadApiEnv()).rejects.toThrow("AUTH_CLIENT_IP_HEADER must be a header name");
  });

  test("reads the secret from BETTER_AUTH_SECRET_FILE", async () => {
    const directory = await mkdtemp(join(tmpdir(), "ntplatform-env-"));
    try {
      const file = join(directory, "secret");
      await writeFile(file, `${secret}\n`);
      setEnv({ AUTH_BACKEND: "better-auth", BETTER_AUTH_SECRET_FILE: file, BETTER_AUTH_URL: "http://localhost:8080" });
      expect((await loadApiEnv()).auth).toMatchObject({ secret });
    } finally {
      await rm(directory, { recursive: true });
    }
  });
});

describe("authentication methods", () => {
  test("name what the start-up log says callers may use", async () => {
    setEnv({});
    expect(authMethods(await loadApiEnv())).toBe("none");
    setEnv({ ADMIN_TOKEN: "a-direct-admin-token" });
    expect(authMethods(await loadApiEnv())).toBe("token");
    const auth = { AUTH_BACKEND: "better-auth", BETTER_AUTH_SECRET: "a-better-auth-secret-of-32-chars!" };
    setEnv({ ...auth, BETTER_AUTH_URL: "http://localhost:8080" });
    expect(authMethods(await loadApiEnv())).toBe("session");
    setEnv({ ...auth, BETTER_AUTH_URL: "http://localhost:8080", ADMIN_TOKEN: "a-direct-admin-token" });
    expect(authMethods(await loadApiEnv())).toBe("session,token");
  });
});

describe("API environment", () => {
  test("reads the admin token from ADMIN_TOKEN or ADMIN_TOKEN_FILE", async () => {
    setEnv({ ADMIN_TOKEN: "a-direct-admin-token" });
    expect((await loadApiEnv()).adminToken).toBe("a-direct-admin-token");

    const directory = await mkdtemp(join(tmpdir(), "ntplatform-env-"));
    try {
      const file = join(directory, "admin-token");
      await writeFile(file, "a-token-from-a-file\n");
      setEnv({ ADMIN_TOKEN_FILE: file });
      expect((await loadApiEnv()).adminToken).toBe("a-token-from-a-file");
    } finally {
      await rm(directory, { recursive: true });
    }
  });

  test("has no admin token when none is set, and rejects a short one", async () => {
    setEnv({});
    expect((await loadApiEnv()).adminToken).toBeUndefined();
    setEnv({ ADMIN_TOKEN: "short" });
    expect(loadApiEnv()).rejects.toThrow("ADMIN_TOKEN must be at least 16 characters");
  });

  test("turns a *. origin into a pattern for any subdomain depth", async () => {
    setEnv({ CORS_ORIGINS: "http://localhost:3000, https://*.ntplatform.localhost" });
    const { corsOrigins } = await loadApiEnv();
    expect(corsOrigins[0]).toBe("http://localhost:3000");
    const pattern = corsOrigins[1];
    if (!(pattern instanceof RegExp)) throw new Error("expected a pattern");
    expect(pattern.test("https://web.feature.ntplatform.localhost")).toBe(true);
    expect(pattern.test("https://ntplatform.localhost")).toBe(false);
    expect(pattern.test("https://evil.example/https://web.ntplatform.localhost")).toBe(false);
    expect(pattern.test("http://web.ntplatform.localhost")).toBe(false);
  });

  test("discovers no plugin package without PLUGINS_DIR", async () => {
    setEnv({ NODE_ENV: "development" });
    expect((await loadApiEnv()).plugins).toEqual({
      directory: undefined,
      allow: { ids: [], paths: [] },
      watch: true,
      retrySeconds: 30,
    });
  });

  test("trusts and watches the plugins directory by default outside production", async () => {
    setEnv({ NODE_ENV: "development", PLUGINS_DIR: "../../plugins" });
    const directory = resolve("../../plugins");
    expect((await loadApiEnv()).plugins).toMatchObject({
      directory,
      allow: { ids: [], paths: [directory] },
      watch: true,
    });
  });

  test("denies every plugin and does not watch by default without NODE_ENV", async () => {
    setEnv({ PLUGINS_DIR: "/srv/plugins" });
    expect((await loadApiEnv()).plugins).toMatchObject({ allow: { ids: [], paths: [] }, watch: false });
  });

  test("denies every plugin and does not watch by default in production", async () => {
    setEnv({ NODE_ENV: "production", PLUGINS_DIR: "/app/plugins" });
    expect((await loadApiEnv()).plugins).toMatchObject({
      directory: "/app/plugins",
      allow: { ids: [], paths: [] },
      watch: false,
    });
  });

  test("reads the allowlist, the watch flag and the retry interval", async () => {
    setEnv({
      PLUGINS_DIR: "/srv/plugins",
      PLUGINS_ALLOW_IDS: "example, greeter",
      PLUGINS_ALLOW_PATHS: "/srv/plugins/trusted",
      PLUGINS_WATCH: "false",
      PLUGINS_RETRY_SECONDS: "5",
    });
    expect((await loadApiEnv()).plugins).toEqual({
      directory: "/srv/plugins",
      allow: { ids: ["example", "greeter"], paths: ["/srv/plugins/trusted"] },
      watch: false,
      retrySeconds: 5,
    });
    // Set but empty: nothing is trusted, not even the directory.
    setEnv({ NODE_ENV: "development", PLUGINS_DIR: "/srv/plugins", PLUGINS_ALLOW_IDS: "" });
    expect((await loadApiEnv()).plugins.allow).toEqual({ ids: [], paths: [] });
  });

  test("rejects an invalid plugin id, watch flag or retry interval", async () => {
    setEnv({ PLUGINS_ALLOW_IDS: "Not An Id" });
    await expect(loadApiEnv()).rejects.toThrow("PLUGINS_ALLOW_IDS contains an invalid plugin id: Not An Id");
    setEnv({ PLUGINS_WATCH: "maybe" });
    await expect(loadApiEnv()).rejects.toThrow("PLUGINS_WATCH must be true or false");
    setEnv({ PLUGINS_RETRY_SECONDS: "0.5" });
    await expect(loadApiEnv()).rejects.toThrow("PLUGINS_RETRY_SECONDS must be at least 1");
  });
});
