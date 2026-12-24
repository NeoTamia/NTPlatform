import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres, { PostgresError } from "postgres";

/** Session advisory lock key of the host migrations. */
export const MIGRATIONS_LOCK = 734812906;

/** Default wait for a lock, advisory or held by a table a migration changes. */
const DEFAULT_LOCK_TIMEOUT_MS = 60_000;

/** Postgres `lock_not_available`, raised when `lock_timeout` runs out. */
const LOCK_NOT_AVAILABLE = "55P03";

export interface MigrationRun {
  readonly migrationsFolder: string;
  /**
   * Schema and table that record the applied migrations; Drizzle's defaults otherwise. A schema
   * shared by several runs is created first under the host lock, so that runs holding different
   * locks never race to create it.
   */
  readonly migrationsSchema?: string;
  readonly migrationsTable?: string;
  /** Session advisory lock: one bigint key, or two int keys. */
  readonly lock: number | readonly [number, number];
  /** How long to wait for a lock, in milliseconds. Defaults to 60 seconds. */
  readonly lockTimeout?: number;
  /** `search_path` of the migration session, so unqualified names land in this schema. */
  readonly searchPath?: string;
  /** Called once the lock is held, before the migrations run. Tests use it to drop the connection. */
  readonly onLocked?: (backendPid: number) => Promise<void>;
}

/** The wait for the migration lock, or for the shared schema's, ran out. */
export class LockWaitTimeout extends Error {
  constructor(readonly waitedMs: number) {
    super(`waited ${waitedMs}ms for the migration lock`);
    this.name = "LockWaitTimeout";
  }
}

/**
 * Applies the pending migrations of a folder while holding a session advisory lock, so that hosts
 * starting together apply each migration once.
 *
 * @throws LockWaitTimeout when a lock is not acquired within `lockTimeout`.
 * @throws Error when the connection that held the lock was lost: the lock did not hold.
 */
export async function migrateLocked(databaseUrl: string, run: MigrationRun): Promise<void> {
  const lockTimeout = Math.max(1, Math.trunc(run.lockTimeout ?? DEFAULT_LOCK_TIMEOUT_MS));
  let closed = false;
  // A dedicated single connection holds the session lock across Drizzle's migration transaction.
  const client = postgres(databaseUrl, {
    max: 1,
    max_lifetime: 0,
    idle_timeout: 0,
    onnotice: () => {},
    // postgres.js reconnects silently, and a new session no longer holds the lock.
    onclose: () => {
      closed = true;
    },
    ...(run.searchPath === undefined ? {} : { connection: { search_path: run.searchPath } }),
  });
  const waitFor = async (lock: Promise<unknown>) => {
    try {
      await lock;
    } catch (error) {
      if (error instanceof PostgresError && error.code === LOCK_NOT_AVAILABLE) {
        throw new LockWaitTimeout(lockTimeout);
      }
      throw error;
    }
  };
  try {
    // `SET` takes no parameters; `lockTimeout` is an integer.
    await client.unsafe(`set lock_timeout = ${lockTimeout}`);
    if (run.migrationsSchema !== undefined && run.lock !== MIGRATIONS_LOCK) {
      await waitFor(client`select pg_advisory_lock(${MIGRATIONS_LOCK})`);
      await client`create schema if not exists ${client(run.migrationsSchema)}`;
      await client`select pg_advisory_unlock(${MIGRATIONS_LOCK})`;
    }
    if (typeof run.lock === "number") await waitFor(client`select pg_advisory_lock(${run.lock})`);
    else await waitFor(client`select pg_advisory_lock(${run.lock[0]}, ${run.lock[1]})`);
    const [session] = await client<{ pid: number }[]>`select pg_backend_pid() as pid`;
    closed = false;
    await run.onLocked?.(session?.pid ?? 0);
    await migrate(drizzle({ client }), {
      migrationsFolder: run.migrationsFolder,
      ...(run.migrationsSchema === undefined ? {} : { migrationsSchema: run.migrationsSchema }),
      ...(run.migrationsTable === undefined ? {} : { migrationsTable: run.migrationsTable }),
    });
    const [after] = await client<{ pid: number }[]>`select pg_backend_pid() as pid`;
    if (closed || after?.pid !== session?.pid) {
      throw new Error("the connection holding the migration lock was lost; the migrations ran without the lock");
    }
  } finally {
    // Closing the connection releases the lock even when a migration fails.
    await client.end({ timeout: 5 });
  }
}

export async function runMigrations(databaseUrl: string): Promise<void> {
  const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));
  await migrateLocked(databaseUrl, { migrationsFolder, lock: MIGRATIONS_LOCK });
}
