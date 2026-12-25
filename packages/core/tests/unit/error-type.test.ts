import { expect, test } from "bun:test";
import { Data } from "effect";
import { errorType } from "@/error-type";

const secret = "/run/secrets/token-XYZ";

test("names a tagged error by its tag, and a standard error by its class", () => {
  class StoreUnreachable extends Data.TaggedError("StoreUnreachable")<{ readonly host: string }> {}
  expect(errorType(new StoreUnreachable({ host: secret }))).toBe("StoreUnreachable");
  expect(errorType(new TypeError(secret))).toBe("TypeError");
  expect(errorType({ _tag: "NotFound", detail: secret })).toBe("NotFound");
});

test("never repeats a name or a tag the code chose freely", () => {
  class Leak extends Error {
    override name = secret;
  }
  expect(errorType(new Leak(secret))).toBe("Error");
  expect(errorType(new (class Custom extends Error {})(secret))).toBe("Error");
  expect(errorType({ _tag: secret })).toBe("UnknownError");
  expect(errorType(Object.assign(new Error(secret), { _tag: secret }))).toBe("Error");
  expect(errorType(secret)).toBe("UnknownError");
  expect(errorType(undefined)).toBe("UnknownError");
});

const throwing = () => {
  throw new Error(secret);
};

test("never throws, whatever reading the error does", () => {
  class Getter extends Error {
    override get name(): string {
      return throwing();
    }
  }
  const tagTrap = new Proxy({}, { has: throwing });
  const prototypeTrap = new Proxy({}, { getPrototypeOf: throwing });
  const tagGetter = Object.defineProperty({}, "_tag", { get: throwing });
  expect(errorType(new Getter())).toBe("UnknownError");
  expect(errorType(tagTrap)).toBe("UnknownError");
  expect(errorType(prototypeTrap)).toBe("UnknownError");
  expect(errorType(tagGetter)).toBe("UnknownError");
});
