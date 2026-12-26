import { describe, expect, test } from "bun:test";
import { makeRedisCacheStore } from "../../src";

const url = "redis://127.0.0.1:1";

describe("redis cache options", () => {
  test("refuses a key prefix that could overlap another namespace", () => {
    for (const keyPrefix of ["", "a:b", "a*", "x".repeat(65), "é"]) {
      expect(() => makeRedisCacheStore({ url, keyPrefix })).toThrow(RangeError);
    }
    expect(() => makeRedisCacheStore({ url, keyPrefix: "prod.eu-1_a" })).not.toThrow();
  });

  test("refuses a SCAN step that is not a positive integer", () => {
    for (const scanCount of [0, -1, 2.5]) expect(() => makeRedisCacheStore({ url, scanCount })).toThrow(RangeError);
  });
});
