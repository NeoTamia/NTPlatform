import { fileURLToPath } from "node:url";
import { MIGRATIONS_LOCK, migrateLocked } from "@neotamia/ntplatform-database";
import { JOBS_SCHEMA } from "./schema";

/**
 * Session advisory lock of the backend's migrations: the two-key form, as the plugins' (whose
 * second key is the CRC of a `plugin_` schema name, never this one's).
 */
export const JOBS_MIGRATIONS_LOCK: readonly [number, number] = [MIGRATIONS_LOCK, Bun.hash.crc32(JOBS_SCHEMA) | 0];

/**
 * Where the applied migrations are recorded: next to the host's own (`drizzle.__drizzle_migrations`),
 * not among the plugins' (`ntplatform_migrations`), which belong to the plugins' lifecycle.
 */
export const JOBS_MIGRATIONS_TABLE = { schema: "drizzle", table: "__ntplatform_jobs_migrations" } as const;

export interface JobsMigrationOptions {
  /** How long to wait for another host's run, in milliseconds. Defaults to 60 seconds. */
  readonly lockTimeout?: number;
  /** Cancels the run when aborted (see `migrateLocked`). */
  readonly signal?: AbortSignal;
}

/**
 * Applies the backend's pending migrations under its advisory lock, as the host's and the plugins'
 * are: hosts starting together apply each one once. They are recorded in
 * {@link JOBS_MIGRATIONS_TABLE}. Run it before serving traffic.
 */
export async function runJobsMigrations(databaseUrl: string, options: JobsMigrationOptions = {}): Promise<void> {
  await migrateLocked(databaseUrl, {
    migrationsFolder: fileURLToPath(new URL("../migrations", import.meta.url)),
    migrationsSchema: JOBS_MIGRATIONS_TABLE.schema,
    migrationsTable: JOBS_MIGRATIONS_TABLE.table,
    lock: JOBS_MIGRATIONS_LOCK,
    ...(options.lockTimeout === undefined ? {} : { lockTimeout: options.lockTimeout }),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
}
