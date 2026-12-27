import { expect, test } from "bun:test";
import { expiredLeaseKeys, leaseExpiryIntervalMs } from "@/lease";

test("lease expiry selects the leases not renewed within half the lease", () => {
  const running = new Map([
    ["fresh", { renewedAt: 501 }],
    ["boundary", { renewedAt: 500 }],
    ["stale", { renewedAt: 499 }],
  ]);
  expect(expiredLeaseKeys(running, 1_000, 1_000)).toEqual(["boundary", "stale"]);
  expect(leaseExpiryIntervalMs(1_000)).toBe(50);
});
