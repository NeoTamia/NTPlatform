import { describe, expect, test } from "bun:test";
import { adminRequestHeaders } from "../../app/utils/admin";

describe("admin client headers", () => {
  test("send the playground token in development only", () => {
    const accept = "application/json, application/problem+json";
    expect(adminRequestHeaders("a-token", true)).toEqual({ accept, authorization: "Bearer a-token" });
    expect(adminRequestHeaders("a-token", false)).toEqual({ accept });
    expect(adminRequestHeaders("", true)).toEqual({ accept });
  });
});
