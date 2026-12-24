/**
 * Drizzle adapters of the plugin database: the {@link PluginMigrator} port of the core and the
 * {@link PluginDatabase} service of the SDK.
 *
 * Each plugin owns the schema `pluginSchemaName(id)`. Its applied migrations are recorded in
 * `ntplatform_migrations.<that schema name>`, so plugins never share a migrations table.
 *
 * @module
 */
import { MigrationFailed, PluginMigrator, type PluginMigrations } from "@neotamia/ntplatform-core";
import { PluginDatabase, pluginSchemaName, type PluginDatabaseShape } from "@neotamia/ntplatform-sdk/database";
import { DrizzleQueryError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { Effect, Layer } from "effect";
import postgres from "postgres";
import { MIGRATIONS_LOCK, migrateLocked } from "./migrations";

/** Schema of the tables that record each plugin's applied migrations. */
export const PLUGIN_MIGRATIONS_SCHEMA = "ntplatform_migrations";

/**
 * Applies a plugin's pending migrations under a session advisory lock of its own: hosts migrating
 * the same plugin wait for each other, other plugins migrate in parallel. The lock is the two-key
 * form, whose key space does not overlap the host migrations lock; two schemas whose hashes collide
 * only wait for each other.
 */
export async function runPluginMigrations(databaseUrl: string, { pluginId, folder }: PluginMigrations): Promise<void> {
  const schema = pluginSchemaName(pluginId);
  await migrateLocked(databaseUrl, {
    migrationsFolder: folder,
    migrationsSchema: PLUGIN_MIGRATIONS_SCHEMA,
    migrationsTable: schema,
    // `| 0` turns the unsigned CRC into the signed int4 Postgres expects.
    lock: [MIGRATIONS_LOCK, Bun.hash.crc32(schema) | 0],
    searchPath: schema,
  });
}

/** The {@link PluginMigrator} port, backed by Drizzle's migrator. */
export function pluginMigratorLayer(databaseUrl: string): Layer.Layer<PluginMigrator> {
  return Layer.succeed(PluginMigrator, {
    migrate: plugin =>
      Effect.tryPromise({
        try: () => runPluginMigrations(databaseUrl, plugin),
        catch: error => new MigrationFailed({ pluginId: plugin.pluginId, cause: databaseCause(error) }),
      }),
  });
}

export interface PluginDatabaseOptions {
  /** Connections of each plugin's pool. Defaults to 2. */
  readonly max?: number;
  /** Seconds after which an idle connection closes. Defaults to 30. */
  readonly idleTimeout?: number;
}

/**
 * The {@link PluginDatabase} service. Each plugin gets a pool of its own whose `search_path` is only
 * its schema, so unqualified names never reach another plugin's tables or the host's. This keeps
 * plugins apart by name, it is not a privilege boundary: a qualified name still reaches any schema
 * the database user can read.
 */
export function makePluginDatabase(databaseUrl: string, options: PluginDatabaseOptions = {}): PluginDatabaseShape {
  return {
    connect: pluginId =>
      Effect.acquireRelease(
        Effect.sync(() =>
          postgres(databaseUrl, {
            max: options.max ?? 2,
            idle_timeout: options.idleTimeout ?? 30,
            onnotice: () => {},
            connection: { search_path: pluginSchemaName(pluginId) },
          })
        ),
        client => Effect.promise(() => client.end({ timeout: 5 }))
      ).pipe(Effect.map(client => drizzle({ client }))),
  };
}

export function pluginDatabaseLayer(databaseUrl: string, options?: PluginDatabaseOptions): Layer.Layer<PluginDatabase> {
  return Layer.succeed(PluginDatabase, makePluginDatabase(databaseUrl, options));
}

/**
 * Drizzle wraps a failed statement in an error whose message holds the whole query; the database's
 * own error, its cause, says what went wrong.
 */
function databaseCause(error: unknown): unknown {
  return error instanceof DrizzleQueryError && error.cause !== undefined ? error.cause : error;
}
