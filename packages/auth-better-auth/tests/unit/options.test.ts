import { describe, expect, test } from "bun:test";
import { createBetterAuthBackend } from "@/backend";

const options = {
  databaseUrl: "postgres://app:app@127.0.0.1:1/app_test",
  secret: "a-better-auth-secret-of-32-characters",
  trustedOrigins: [],
  clientAddress: { trustedProxies: "none" },
} as const;

describe("backend options", () => {
  test("the base URL is an origin, checked in linear time whatever its length", () => {
    // Many repeated slashes made a backtracking pattern slow (CodeQL js/polynomial-redos).
    const long = `https://api.example.test${"/".repeat(200_000)}x`;
    const started = performance.now();
    expect(() => createBetterAuthBackend({ ...options, baseURL: long })).toThrow("an HTTP origin without a path");
    expect(() =>
      createBetterAuthBackend({ ...options, baseURL: `https://api.example.test${"/".repeat(200_000)}` })
    ).toThrow("an HTTP origin without a path");
    expect(performance.now() - started).toBeLessThan(1_000);
    for (const baseURL of ["https://api.example.test/v1", "https://api.example.test/?a=1", "ftp://api.example.test"]) {
      expect(() => createBetterAuthBackend({ ...options, baseURL })).toThrow("an HTTP origin without a path");
    }
  });

  test("refuses a short secret and SameSite=None without https", () => {
    expect(() => createBetterAuthBackend({ ...options, baseURL: "https://api.example.test", secret: "short" })).toThrow(
      "at least 32 characters"
    );
    expect(() => createBetterAuthBackend({ ...options, baseURL: "http://localhost:8080", sameSite: "none" })).toThrow(
      "SameSite=None cookies need an https base URL"
    );
  });
});
