/**
 * Migrations of the authentication tables, applied like the host's: under a session advisory lock
 * on a dedicated connection, so that hosts starting together apply each migration once.
 *
 * @module
 */
import { fileURLToPath } from "node:url";
import { PLUGIN_MIGRATIONS_SCHEMA, migrateLocked } from "@neotamia/ntplatform-database";
import { AUTH_SCHEMA } from "./schema";

/**
 * Session advisory lock of these migrations: a single key next to the host's (734812906), whose
 * key space the plugins' two-key locks do not share.
 */
export const AUTH_MIGRATIONS_LOCK = 734812907;

/**
 * Where drizzle-kit writes the migrations. `auth-migrations`, not `migrations`: a host that bundles
 * its code (the API image) copies them next to its bundle, beside the host's own `migrations`.
 */
export const AUTH_MIGRATIONS_FOLDER = fileURLToPath(new URL("../auth-migrations", import.meta.url));

export interface AuthMigrationOptions {
  /** Defaults to {@link AUTH_MIGRATIONS_FOLDER}. */
  readonly migrationsFolder?: string;
  /** How long to wait for a lock, in milliseconds. Defaults to 60 seconds. */
  readonly lockTimeout?: number;
}

/**
 * Applies the pending migrations of the authentication tables. They are recorded in
 * `ntplatform_migrations.ntplatform_auth`, next to the plugins' own records.
 *
 * @throws LockWaitTimeout when another host holds the lock longer than `lockTimeout`.
 */
export async function migrateAuth(databaseUrl: string, options: AuthMigrationOptions = {}): Promise<void> {
  await migrateLocked(databaseUrl, {
    migrationsFolder: options.migrationsFolder ?? AUTH_MIGRATIONS_FOLDER,
    migrationsSchema: PLUGIN_MIGRATIONS_SCHEMA,
    migrationsTable: AUTH_SCHEMA,
    lock: AUTH_MIGRATIONS_LOCK,
    ...(options.lockTimeout === undefined ? {} : { lockTimeout: options.lockTimeout }),
  });
}
