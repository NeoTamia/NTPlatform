import { describe, expect, test } from "bun:test";
import { absoluteBaseURL, adminRequestHeaders } from "../../app/utils/admin";

describe("admin client headers", () => {
  test("send the playground token in development only", () => {
    const accept = "application/json, application/problem+json";
    expect(adminRequestHeaders("a-token", true)).toEqual({ accept, authorization: "Bearer a-token" });
    expect(adminRequestHeaders("a-token", false)).toEqual({ accept });
    expect(adminRequestHeaders("", true)).toEqual({ accept });
  });

  test("resolve a relative or empty base URL against the page's origin", () => {
    const origin = "https://web.ntplatform.localhost";
    expect(absoluteBaseURL("https://api.example/", origin)).toBe("https://api.example");
    expect(absoluteBaseURL("http://localhost:8080", origin)).toBe("http://localhost:8080");
    expect(absoluteBaseURL("", origin)).toBe(origin);
    expect(absoluteBaseURL("/", origin)).toBe(origin);
    expect(absoluteBaseURL("/backend/", origin)).toBe(`${origin}/backend`);
  });
});
