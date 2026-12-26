import { describe, expect, test } from "bun:test";
import { resolveClientAddress, trustedProxyList } from "@/client-address";

const request = (forwarded?: string, header = "x-forwarded-for") =>
  new Request("https://api.example.test/api/auth/sign-in/email", {
    headers: forwarded === undefined ? {} : { [header]: forwarded },
  });

describe("client addresses", () => {
  test("are the socket's peer when clients reach the API directly", () => {
    const options = { trustedProxies: "none" } as const;
    expect(resolveClientAddress(request("203.0.113.9"), "198.51.100.1", options, undefined)).toBe("198.51.100.1");
    expect(resolveClientAddress(request(), "::ffff:198.51.100.1", options, undefined)).toBe("198.51.100.1");
    expect(resolveClientAddress(request(), undefined, options, undefined)).toBeUndefined();
  });

  test("behind trusted proxies, are the first hop from the right that is not one of them", () => {
    const options = { trustedProxies: ["10.0.0.0/8", "2001:db8::/32"] };
    const proxies = trustedProxyList(options.trustedProxies);
    const resolve = (forwarded: string | undefined, socket = "10.0.0.1") =>
      resolveClientAddress(request(forwarded), socket, options, proxies);
    expect(resolve("203.0.113.9")).toBe("203.0.113.9");
    expect(resolve("1.2.3.4, 203.0.113.9, 10.0.0.2")).toBe("203.0.113.9");
    expect(resolve("203.0.113.9", "2001:db8::1")).toBe("203.0.113.9");
    // The peer itself is not a trusted proxy: the header is someone else's word.
    expect(resolve("203.0.113.9", "198.51.100.1")).toBe("198.51.100.1");
    // Every hop trusted: the rightmost one, never a hop a client could have written on the left.
    expect(resolve(undefined)).toBe("10.0.0.1");
    expect(resolve("10.0.0.3, 10.0.0.2")).toBe("10.0.0.1");
    // A hop that is not an address, reached through trusted proxies only: unknown.
    expect(resolve("not-an-address, 10.0.0.2")).toBeUndefined();
  });

  test("read the header the proxies set", () => {
    const options = { trustedProxies: ["10.0.0.1"], header: "x-real-ip" };
    const proxies = trustedProxyList(options.trustedProxies);
    expect(resolveClientAddress(request("203.0.113.9", "x-real-ip"), "10.0.0.1", options, proxies)).toBe("203.0.113.9");
    expect(resolveClientAddress(request("203.0.113.9"), "10.0.0.1", options, proxies)).toBe("10.0.0.1");
  });

  test("refuse a trusted proxy that is neither an address nor a range", () => {
    for (const entry of ["proxy.internal", "10.0.0.0/33", "10.0.0.0/", "10.0.0.0/8/1", ""]) {
      expect(() => trustedProxyList([entry])).toThrow(`Invalid trusted proxy "${entry}"`);
    }
  });
});
