import { describe, expect, test } from "bun:test";
import { logEventOf } from "@/log-events";

describe("Better Auth's log lines", () => {
  test("become fixed events, never their text", () => {
    expect(logEventOf("error", "Invalid origin: https://evil.test")).toEqual({
      level: "warn",
      event: "auth.origin_refused",
    });
    expect(logEventOf("error", "Invalid callbackURL: https://evil.test/x")).toEqual({
      level: "warn",
      event: "auth.redirect_refused",
    });
    expect(logEventOf("warn", "Rate limiting could not determine a client IP and is falling back")).toEqual({
      level: "error",
      event: "auth.rate_limit.no_ip",
    });
    expect(logEventOf("warn", "Invalid password")).toEqual({ level: "info", event: "auth.sign_in.failed" });
    expect(logEventOf("info", "Sign-up attempt for existing email: ada@example.test")).toEqual({
      level: "info",
      event: "auth.sign_up.existing_email",
    });
  });

  test("drop the hint that only repeats a refused origin, and keep the level of an unknown line", () => {
    expect(logEventOf("info", "If it's a valid URL, please add https://evil.test to trustedOrigins")).toBeUndefined();
    expect(logEventOf("warn", "Something new about ada@example.test")).toEqual({
      level: "warn",
      event: "auth.better_auth",
    });
  });
});
