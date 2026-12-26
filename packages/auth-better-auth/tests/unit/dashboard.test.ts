import { describe, expect, test } from "bun:test";
import { isSessionAnswer, redirectTarget } from "../../dashboard/app/utils/session";

describe("the dashboard layer", () => {
  test("reads the answer of GET /api/v1/me", () => {
    expect(isSessionAnswer({ principal: null, rules: [] })).toBe(true);
    expect(isSessionAnswer({ principal: { id: "1", displayName: "Ada" }, rules: [{ action: "read" }] })).toBe(true);
    expect(isSessionAnswer({ principal: { id: "1", displayName: "Ada", email: 1 }, rules: [] })).toBe(false);
    expect(isSessionAnswer({ principal: { id: 1, displayName: "Ada" }, rules: [] })).toBe(false);
    expect(isSessionAnswer({ principal: null, rules: ["read"] })).toBe(false);
    expect(isSessionAnswer({ principal: null })).toBe(false);
  });

  test("redirects after the sign-in only to a page of the dashboard", () => {
    expect(redirectTarget("/plugins/example?tab=1")).toBe("/plugins/example?tab=1");
    for (const value of [undefined, "", "https://evil.test", "//evil.test", "/\\evil.test", "/login", ["/x"]]) {
      expect(redirectTarget(value)).toBe("/plugins");
    }
  });
});
