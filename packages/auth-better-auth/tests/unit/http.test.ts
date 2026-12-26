import { describe, expect, test } from "bun:test";
import { cookiesUsable, requestOrigin, withProblemErrors } from "@/http";

const trusted = ["https://web.example.test", /^https:\/\/(?:[a-z0-9-]+\.)+preview\.example\.test$/];
const request = (method: string, headers: Record<string, string> = {}) =>
  new Request("https://api.example.test/api/v1/plugins/a/enable", { method, headers });

describe("the session cookie", () => {
  test("is usable by any safe request, whatever its origin", () => {
    for (const method of ["GET", "HEAD", "OPTIONS"]) {
      expect(cookiesUsable(request(method, { origin: "https://evil.test" }), trusted)).toBe(true);
    }
  });

  test("is usable by a request that changes something only from a trusted origin", () => {
    expect(cookiesUsable(request("POST", { origin: "https://web.example.test" }), trusted)).toBe(true);
    expect(cookiesUsable(request("DELETE", { origin: "https://pr-1.preview.example.test" }), trusted)).toBe(true);
    expect(cookiesUsable(request("POST", { referer: "https://web.example.test/plugins?x=1" }), trusted)).toBe(true);
    expect(cookiesUsable(request("POST", { origin: "https://evil.test" }), trusted)).toBe(false);
    expect(cookiesUsable(request("POST", { origin: "https://web.example.test.evil.test" }), trusted)).toBe(false);
    expect(cookiesUsable(request("POST", { origin: "null" }), trusted)).toBe(false);
    // `Origin: null` is a refusal: a trusted `Referer` does not stand in for it.
    expect(cookiesUsable(request("POST", { origin: "null", referer: "https://web.example.test/" }), trusted)).toBe(
      false
    );
    expect(cookiesUsable(request("PUT"), trusted)).toBe(false);
  });

  test("reads the origin from Origin, then from Referer", () => {
    expect(requestOrigin(request("POST", { origin: "https://a.test", referer: "https://b.test/x" }))).toBe(
      "https://a.test"
    );
    expect(requestOrigin(request("POST", { referer: "https://b.test/x" }))).toBe("https://b.test");
    expect(requestOrigin(request("POST", { referer: "not a url" }))).toBeUndefined();
  });
});

const answer = (status: number, body: unknown, type = "application/json") =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": type, "set-cookie": "a=b" } });

describe("Better Auth's errors", () => {
  test("become problem documents that keep the code, not the message", async () => {
    const response = await withProblemErrors(
      answer(401, { code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password for ada" }),
      "request-1"
    );
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toBe("application/problem+json");
    expect(response.headers.get("set-cookie")).toBe("a=b");
    expect(await response.json()).toEqual({
      type: "invalid-email-or-password",
      code: "INVALID_EMAIL_OR_PASSWORD",
      title: "Invalid email or password",
      status: 401,
      requestId: "request-1",
    });
  });

  test("say nothing of a server error, and name an unknown one by its status", async () => {
    const failed = await withProblemErrors(answer(500, { code: "DB_ERROR", message: "relation missing" }), "r");
    expect(await failed.json()).toMatchObject({ code: "INTERNAL_ERROR", title: "Internal server error" });
    const limited = await withProblemErrors(new Response("Too many", { status: 429 }), "r");
    expect(await limited.json()).toMatchObject({ code: "TOO_MANY_REQUESTS", status: 429 });
    const odd = await withProblemErrors(answer(400, { code: "not a code" }), "r");
    expect(await odd.json()).toMatchObject({ code: "HTTP_ERROR", status: 400 });
  });

  test("leave successes and problem documents as they are", async () => {
    const ok = answer(200, { token: "t" });
    expect(await withProblemErrors(ok, "r")).toBe(ok);
    const problem = answer(403, { code: "FORBIDDEN" }, "application/problem+json");
    expect(await withProblemErrors(problem, "r")).toBe(problem);
  });
});
