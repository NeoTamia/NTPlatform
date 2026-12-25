/**
 * Drizzle adapters of the plugin database: the {@link PluginMigrator} port of the core and the
 * {@link PluginDatabase} service of the SDK.
 *
 * Each plugin owns the schema `pluginSchemaName(id)`. Its applied migrations are recorded in
 * `ntplatform_migrations.<that schema name>`, so plugins never share a migrations table.
 *
 * Connection budget, per host: one pool per enabled plugin that connects (`max` connections each,
 * 2 by default, idle ones closing after `idleTimeout`), plus one dedicated connection per migration
 * run. Across hosts: plugins x `max` x hosts, plus the migrations running at that moment, plus the
 * host's own pool. Keep it under the server's `max_connections`.
 *
 * @module
 */
import { MigrationFailed, MigrationLocked, PluginMigrator, type PluginMigrations } from "@neotamia/ntplatform-core";
import { Plugin } from "@neotamia/ntplatform-sdk";
import {
  PluginDatabase,
  pluginSchemaName,
  type PluginDatabaseShape,
  type PluginDb,
} from "@neotamia/ntplatform-sdk/database";
import { DrizzleQueryError } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { Duration, Effect, Layer } from "effect";
import postgres, { PostgresError } from "postgres";
import { LockWaitTimeout, MIGRATIONS_LOCK, MigrationCancelled, migrateLocked } from "./migrations";

/** Schema of the tables that record each plugin's applied migrations. */
export const PLUGIN_MIGRATIONS_SCHEMA = "ntplatform_migrations";

/**
 * Session advisory lock of a plugin's migrations: the two-key form, whose key space does not
 * overlap the single-key host lock. Two schemas whose hashes collide only wait for each other.
 */
export function pluginMigrationLock(pluginId: string): readonly [number, number] {
  // `| 0` turns the unsigned CRC into the signed int4 Postgres expects.
  return [MIGRATIONS_LOCK, Bun.hash.crc32(pluginSchemaName(pluginId)) | 0];
}

export interface PluginMigrationRun extends Omit<PluginMigrations, "timeout"> {
  /** How long the caller waits for the run. Defaults to 5 minutes. */
  readonly timeout?: Duration.Input;
  /** Called once the lock is held, before the migrations run (see `migrateLocked`). */
  readonly onLocked?: (backendPid: number) => Promise<void>;
  /** Cancels the run when aborted (see `migrateLocked`). */
  readonly signal?: AbortSignal;
}

/**
 * Applies a plugin's pending migrations under its own advisory lock: hosts migrating the same
 * plugin run one after the other. The shared `ntplatform_migrations` schema is created first, under
 * the host lock, so that two plugins migrating for the first time never race to create it.
 *
 * The wait for a lock is half of `timeout`, so that a host still blocked by another one gives up
 * with {@link LockWaitTimeout} while its caller still waits, instead of timing out itself.
 */
export async function runPluginMigrations(databaseUrl: string, run: PluginMigrationRun): Promise<void> {
  const schema = pluginSchemaName(run.pluginId);
  const timeout = Duration.fromInputUnsafe(run.timeout ?? "5 minutes");
  await migrateLocked(databaseUrl, {
    migrationsFolder: run.folder,
    migrationsSchema: PLUGIN_MIGRATIONS_SCHEMA,
    migrationsTable: schema,
    lock: pluginMigrationLock(run.pluginId),
    lockTimeout: Duration.toMillis(timeout) / 2,
    searchPath: schema,
    ...(run.onLocked === undefined ? {} : { onLocked: run.onLocked }),
    ...(run.signal === undefined ? {} : { signal: run.signal }),
  });
}

/**
 * The {@link PluginMigrator} port, backed by Drizzle's migrator. Interrupting a run cancels it
 * (see `migrateLocked`), and the interruption ends once its session has: rolled back, unlocked.
 * A session the cancellation could not terminate is logged (Effect's logger): it ends on its own
 * within a second or so, as soon as it sees its client gone.
 */
export function pluginMigratorLayer(databaseUrl: string): Layer.Layer<PluginMigrator> {
  return Layer.succeed(PluginMigrator, {
    migrate: plugin =>
      Effect.callback<void, MigrationFailed | MigrationLocked>((resume, signal) => {
        const run = runPluginMigrations(databaseUrl, { ...plugin, signal });
        run.then(
          () => resume(Effect.void),
          (error: unknown) =>
            resume(
              Effect.fail(
                error instanceof LockWaitTimeout
                  ? new MigrationLocked({ pluginId: plugin.pluginId, waited: Duration.millis(error.waitedMs) })
                  : migrationFailed(plugin.pluginId, databaseCause(error))
              )
            )
        );
        // Run on interruption, once the signal aborted: waits for the cancelled run to end.
        return Effect.promise(() => run.then(constUndefined, (error: unknown) => error)).pipe(
          Effect.flatMap(error =>
            error instanceof MigrationCancelled &&
            (error.termination === "refused" || error.termination === "unreachable")
              ? Effect.logWarning("plugin migration session not terminated", {
                  plugin: plugin.pluginId,
                  termination: error.termination,
                })
              : Effect.void
          )
        );
      }),
  });
}

const constUndefined = (): undefined => undefined;

export interface PluginDatabaseOptions {
  /** Connections of each plugin's pool. Defaults to 2. */
  readonly max?: number;
  /** Seconds after which an idle connection closes. Defaults to 30. */
  readonly idleTimeout?: number;
}

/**
 * The {@link PluginDatabase} service. Each plugin gets one pool, shared by every `connect` it makes
 * and closed with the last scope that holds it. Its `search_path` is only the plugin's schema, so
 * unqualified names never reach another plugin's tables or the host's. This keeps plugins apart by
 * name, it is not a privilege boundary: a qualified name still reaches any schema the database user
 * can read. See the module documentation for the connection budget.
 */
export function makePluginDatabase(databaseUrl: string, options: PluginDatabaseOptions = {}): PluginDatabaseShape {
  const pools = new Map<string, { readonly client: postgres.Sql; readonly db: PluginDb; users: number }>();
  const open = (pluginId: string) => {
    const existing = pools.get(pluginId);
    if (existing) {
      existing.users++;
      return existing;
    }
    const client = postgres(databaseUrl, {
      max: options.max ?? 2,
      idle_timeout: options.idleTimeout ?? 30,
      onnotice: () => {},
      connection: { search_path: pluginSchemaName(pluginId) },
    });
    const pool = { client, db: drizzle({ client }), users: 1 };
    pools.set(pluginId, pool);
    return pool;
  };
  const close = (pluginId: string, pool: { readonly client: postgres.Sql; users: number }) =>
    Effect.suspend(() => {
      if (--pool.users > 0) return Effect.void;
      pools.delete(pluginId);
      return Effect.promise(() => pool.client.end({ timeout: 5 }));
    });
  return {
    connect: Effect.gen(function* () {
      // The plugin's own identity, which the manager sets: never an id the caller passes.
      const { id } = yield* Plugin;
      const pool = yield* Effect.acquireRelease(
        Effect.sync(() => open(id)),
        opened => close(id, opened)
      );
      return pool.db;
    }),
  };
}

export function pluginDatabaseLayer(databaseUrl: string, options?: PluginDatabaseOptions): Layer.Layer<PluginDatabase> {
  return Layer.succeed(PluginDatabase, makePluginDatabase(databaseUrl, options));
}

/**
 * Drizzle wraps a failed statement in an error whose message holds the whole query; the database's
 * own error, its cause, says what went wrong.
 */
/** The run's failure, with the SQLSTATE when the database answered one (`postgres` sets `code`). */
function migrationFailed(pluginId: string, cause: unknown): MigrationFailed {
  const code = cause instanceof PostgresError ? cause.code : undefined;
  return new MigrationFailed({ pluginId, cause, ...(typeof code === "string" ? { sqlState: code } : {}) });
}

function databaseCause(error: unknown): unknown {
  return error instanceof DrizzleQueryError && error.cause !== undefined ? error.cause : error;
}
