import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

/** Session advisory lock key of the host migrations. */
export const MIGRATIONS_LOCK = 734812906;

export interface MigrationRun {
  readonly migrationsFolder: string;
  /** Schema and table that record the applied migrations; Drizzle's defaults otherwise. */
  readonly migrationsSchema?: string;
  readonly migrationsTable?: string;
  /** Session advisory lock: one bigint key, or two int keys. */
  readonly lock: number | readonly [number, number];
  /** `search_path` of the migration session, so unqualified names land in this schema. */
  readonly searchPath?: string;
}

/**
 * Applies the pending migrations of a folder while holding a session advisory lock, so that hosts
 * starting together apply each migration once.
 */
export async function migrateLocked(databaseUrl: string, run: MigrationRun): Promise<void> {
  // A dedicated single connection holds the session lock across Drizzle's migration transaction.
  const client = postgres(databaseUrl, {
    max: 1,
    max_lifetime: 0,
    idle_timeout: 0,
    onnotice: () => {},
    ...(run.searchPath === undefined ? {} : { connection: { search_path: run.searchPath } }),
  });
  try {
    await client`set lock_timeout = '60s'`;
    if (typeof run.lock === "number") await client`select pg_advisory_lock(${run.lock})`;
    else await client`select pg_advisory_lock(${run.lock[0]}, ${run.lock[1]})`;
    await migrate(drizzle({ client }), {
      migrationsFolder: run.migrationsFolder,
      ...(run.migrationsSchema === undefined ? {} : { migrationsSchema: run.migrationsSchema }),
      ...(run.migrationsTable === undefined ? {} : { migrationsTable: run.migrationsTable }),
    });
  } finally {
    // Closing the connection releases the lock even when a migration fails.
    await client.end({ timeout: 5 });
  }
}

export async function runMigrations(databaseUrl: string): Promise<void> {
  const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));
  await migrateLocked(databaseUrl, { migrationsFolder, lock: MIGRATIONS_LOCK });
}
