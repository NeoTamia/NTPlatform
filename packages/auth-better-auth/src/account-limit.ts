/**
 * Limits per account, on top of Better Auth's limits per client address: a guesser spread over
 * many addresses (a botnet, rotating proxies) still gets few tries at one account.
 *
 * Attempts count in a fixed window, and a success clears the count. A limit per account lets a
 * stranger lock an account out for the window by failing on purpose; the window is short for that.
 *
 * @module
 */
import { eq, lt, sql } from "drizzle-orm";
import type { Database } from "@neotamia/ntplatform-database";
import { accountLimit } from "./schema";

export interface AccountRule {
  /** Seconds the window lasts. */
  readonly window: number;
  /** Attempts allowed in a window. */
  readonly max: number;
}

/** Sign-ins with one email: 10 every 15 minutes. */
export const SIGN_IN_PER_ACCOUNT: AccountRule = { window: 15 * 60, max: 10 };

/** Password changes of one user: 5 every 15 minutes. */
export const PASSWORD_CHANGE_PER_ACCOUNT: AccountRule = { window: 15 * 60, max: 5 };

export function accountLimiter(db: Pick<Database, "execute" | "delete">) {
  return {
    /** Counts an attempt; resolves with whether it is within the limit. One statement: no race. */
    async consume(key: string, rule: AccountRule): Promise<boolean> {
      const result = await db.execute<{ count: number }>(sql`
        insert into ${accountLimit} (key, count, window_start) values (${key}, 1, now())
        on conflict (key) do update set
          count = case when ${accountLimit.windowStart} < now() - make_interval(secs => ${rule.window})
            then 1 else ${accountLimit.count} + 1 end,
          window_start = case when ${accountLimit.windowStart} < now() - make_interval(secs => ${rule.window})
            then now() else ${accountLimit.windowStart} end
        returning count`);
      const [row] = result as unknown as { count: number }[];
      return (row?.count ?? 0) <= rule.max;
    },
    /** Clears an account's count after a success, and the counts of windows long gone. */
    async reset(key: string): Promise<void> {
      await db.delete(accountLimit).where(eq(accountLimit.key, key));
      await db.delete(accountLimit).where(lt(accountLimit.windowStart, sql`now() - interval '1 day'`));
    },
  };
}
