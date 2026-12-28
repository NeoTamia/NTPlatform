/**
 * Share of the lease after which a job whose lease was not renewed is interrupted. The check runs
 * every twentieth of the lease, so the interruption comes by 0.55 of the lease after the last
 * renewal: before another host may take the job (once the lease ended), with the renewal period
 * (a third, BullMQ: a quarter, of the lease) to spare for when that renewal was. A healthy lease,
 * renewed every period, stays below unless a renewal takes longer than a sixth of the lease.
 */
const EXPIRY_SHARE = 0.5;

/** Milliseconds between the lease-expiry checks of a backend. */
export const leaseExpiryIntervalMs = (leaseMs: number): number => leaseMs / 20;

/** Keys of the running leases not renewed within half their lease, at `now`. */
export const expiredLeaseKeys = (
  running: ReadonlyMap<string, { readonly renewedAt: number }>,
  leaseMs: number,
  now: number = Date.now()
): string[] => {
  const expired = now - leaseMs * EXPIRY_SHARE;
  return [...running].filter(([, entry]) => entry.renewedAt <= expired).map(([key]) => key);
};
