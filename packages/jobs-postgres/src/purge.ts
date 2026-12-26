import { drizzle } from "drizzle-orm/postgres-js";
import { eq, inArray } from "drizzle-orm";
import postgres from "postgres";
import { jobs, rateLimits, schedules } from "./schema";

/** Jobs deleted per statement. */
const BATCH = 1_000;

/**
 * Deletes everything the backend keeps for a plugin: its jobs, whatever their state, its rate
 * limit windows and its cron schedules. For a plugin uninstalled for good: the retention only
 * deletes finished jobs, and a plugin that never comes back leaves its waiting ones, its windows
 * and its schedules behind. Run it once no host works the plugin any more.
 */
export async function purgePluginJobs(databaseUrl: string, pluginId: string): Promise<void> {
  const client = postgres(databaseUrl, { max: 1, onnotice: () => {} });
  const db = drizzle({ client });
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- one batch after the other, on purpose.
      const deleted = await db
        .delete(jobs)
        .where(inArray(jobs.id, db.select({ id: jobs.id }).from(jobs).where(eq(jobs.plugin, pluginId)).limit(BATCH)))
        .returning({ id: jobs.id });
      if (deleted.length < BATCH) break;
    }
    await db.delete(rateLimits).where(eq(rateLimits.plugin, pluginId));
    await db.delete(schedules).where(eq(schedules.plugin, pluginId));
  } finally {
    await client.end({ timeout: 5 });
  }
}
