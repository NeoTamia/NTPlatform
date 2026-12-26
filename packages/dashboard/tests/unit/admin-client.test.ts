import { describe, expect, test } from "bun:test";
import { absoluteBaseURL, adminClientCredentials, adminRequestHeaders } from "../../app/utils/admin";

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

  test("pass any other base URL on, without throwing on a malformed one", () => {
    const origin = "https://web.example";
    // Not a path: never resolved against the origin (Eden adds the scheme itself).
    expect(absoluteBaseURL("api.example.com", origin)).toBe("api.example.com");
    // Malformed: the requests fail, not the dashboard's setup.
    expect(absoluteBaseURL("http://", origin)).toBe("http://");
    expect(absoluteBaseURL("http://[::1", origin)).toBe("http://[::1");
  });
});

describe("admin client credentials", () => {
  const accept = "application/json, application/problem+json";

  test("with a session, send its cookie and never the token", () => {
    expect(adminClientCredentials("session", "a-token", true)).toEqual({ headers: { accept }, credentials: "include" });
  });

  test("with the token, send it in development and no cookie", () => {
    expect(adminClientCredentials("token", "a-token", true)).toEqual({
      headers: { accept, authorization: "Bearer a-token" },
    });
    expect(adminClientCredentials("token", "a-token", false)).toEqual({ headers: { accept } });
  });
});
