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

/** A standard error that carries a tag. */
const tagged = (tag: string) => Object.assign(new Error(secret), { _tag: tag });

test("shows a tag that reads as data as the generic type", () => {
  class Named extends Data.TaggedError("StoreUnreachable")<{}> {}
  expect(errorType(new Named())).toBe("StoreUnreachable");
  expect(errorType(tagged("A".repeat(48)))).toBe("Error");
  expect(errorType(tagged(`Token${"x".repeat(44)}`))).toBe("Error");
  expect(errorType(tagged("Token12345678"))).toBe("Error");
  expect(errorType(tagged("Token1234567"))).toBe("Token1234567");
  expect(errorType(tagged("AKIAIOSFODNN7EXAMPLE"))).toBe("Error");
  expect(errorType(tagged("HTTPTimeoutError"))).toBe("HTTPTimeoutError");
  expect(errorType({ _tag: "Token12345678" })).toBe("UnknownError");
});
