import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadApiEnv } from "@/env";

const keys = ["DATABASE_URL", "ADMIN_TOKEN", "ADMIN_TOKEN_FILE", "CORS_ORIGINS", "NOOK_URL"] as const;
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
});
