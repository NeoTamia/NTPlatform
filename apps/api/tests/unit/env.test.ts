import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { loadApiEnv } from "@/env";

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
  "JOBS_BACKEND",
  "REDIS_URL",
  "REDIS_URL_FILE",
  "JOBS_REDIS_PREFIX",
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

  test("runs jobs on PostgreSQL by default, or on none", async () => {
    setEnv({});
    expect((await loadApiEnv()).jobs).toEqual({ backend: "postgres" });
    setEnv({ JOBS_BACKEND: "none" });
    expect((await loadApiEnv()).jobs).toEqual({ backend: "none" });
    setEnv({ JOBS_BACKEND: "kafka" });
    await expect(loadApiEnv()).rejects.toThrow("JOBS_BACKEND must be none, postgres or bullmq");
  });

  test("runs jobs on BullMQ only with a Redis URL and a prefix BullMQ accepts", async () => {
    setEnv({ JOBS_BACKEND: "bullmq" });
    await expect(loadApiEnv()).rejects.toThrow("JOBS_BACKEND=bullmq requires REDIS_URL or REDIS_URL_FILE");
    setEnv({ JOBS_BACKEND: "bullmq", REDIS_URL: "http://localhost:6379" });
    await expect(loadApiEnv()).rejects.toThrow("REDIS_URL must be a redis:// or rediss:// URL");
    setEnv({ JOBS_BACKEND: "bullmq", REDIS_URL: "redis://localhost:6379", JOBS_REDIS_PREFIX: "a:b" });
    await expect(loadApiEnv()).rejects.toThrow("JOBS_REDIS_PREFIX may only hold");
    setEnv({ JOBS_BACKEND: "bullmq", REDIS_URL: "rediss://cache.internal:6380/2" });
    expect((await loadApiEnv()).jobs).toEqual({
      backend: "bullmq",
      redisUrl: "rediss://cache.internal:6380/2",
      prefix: "ntplatform",
    });
  });
});
