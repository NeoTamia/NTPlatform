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

/** How long a cancellation waits for the migration session to end, in milliseconds. */
const TERMINATE_WAIT_MS = 5_000;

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
  /** Cancels the run when aborted: see `migrateLocked`. */
  readonly signal?: AbortSignal;
}

/**
 * The run was cancelled through its signal. What it had applied in its transaction was rolled
 * back, and its session, with the locks it held, is gone.
 */
export class MigrationCancelled extends Error {
  constructor(options?: ErrorOptions) {
    super("the migrations were cancelled", options);
    this.name = "MigrationCancelled";
  }
}

/**
 * A wait for a lock ran out: the migration lock, the shared schema's, or the lock of a table a
 * migration changes (another session still uses it). Nothing was applied; a later run may succeed.
 */
export class LockWaitTimeout extends Error {
  constructor(
    readonly waitedMs: number,
    readonly lock: "migration" | "table" = "migration"
  ) {
    super(`waited ${waitedMs}ms for ${lock === "migration" ? "the migration lock" : "a table the migrations change"}`);
    this.name = "LockWaitTimeout";
  }
}

/** Whether `error`, or one of its causes (Drizzle wraps the driver's), is Postgres `lock_not_available`. */
function isLockNotAvailable(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current instanceof Error && depth < 5; depth++) {
    if (current instanceof PostgresError && current.code === LOCK_NOT_AVAILABLE) return true;
    current = current.cause;
  }
  return false;
}

/**
 * Applies the pending migrations of a folder while holding a session advisory lock, so that hosts
 * starting together apply each migration once.
 *
 * `lockTimeout` also bounds the wait of each statement for the tables it changes: a migration that
 * waits longer for a table another session uses is rolled back, and fails with `LockWaitTimeout`
 * too, so that the caller retries it like a migration lock held elsewhere.
 *
 * Aborting `signal` cancels the run, whatever it waits for (a lock, a statement): the client
 * stops sending queries, and another connection terminates the migration session with
 * `pg_terminate_backend`, waiting for it to end. Postgres then rolls back the open transaction, so
 * no migration is left half applied, and releases the advisory lock. A cancel request
 * (`pg_cancel_backend`) would not do: it only stops the statement running at that instant, and
 * is lost when the session sits between two statements of the transaction. A run whose commit
 * went through before the session ended stays applied, and resolves.
 *
 * @throws LockWaitTimeout when a lock is not acquired within `lockTimeout`.
 * @throws MigrationCancelled when `signal` aborted the run before it committed.
 * @throws Error when the connection that held the lock was lost: the lock did not hold.
 */
export async function migrateLocked(databaseUrl: string, run: MigrationRun): Promise<void> {
  const { signal } = run;
  if (signal?.aborted) throw new MigrationCancelled();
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
  /** The session to terminate, once known, and the termination once started. */
  let backendPid: number | undefined;
  let terminated: Promise<void> | undefined;
  const cancel = () => {
    // No query from now on: postgres.js would otherwise reconnect, on a session without the lock.
    void client.end({ timeout: 0 });
    if (backendPid !== undefined) terminated ??= terminateBackend(databaseUrl, backendPid);
  };
  signal?.addEventListener("abort", cancel, { once: true });
  const waitFor = async (lock: Promise<unknown>, kind: "migration" | "table" = "migration") => {
    try {
      await lock;
    } catch (error) {
      if (isLockNotAvailable(error)) throw new LockWaitTimeout(lockTimeout, kind);
      throw error;
    }
  };
  try {
    const [first] = await client<{ pid: number }[]>`select pg_backend_pid() as pid`;
    backendPid = first?.pid;
    // Aborted while the session opened: it is known now, and terminated like any other.
    if (signal?.aborted) cancel();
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
    backendPid = session?.pid;
    closed = false;
    await run.onLocked?.(session?.pid ?? 0);
    await waitFor(
      migrate(drizzle({ client }), {
        migrationsFolder: run.migrationsFolder,
        ...(run.migrationsSchema === undefined ? {} : { migrationsSchema: run.migrationsSchema }),
        ...(run.migrationsTable === undefined ? {} : { migrationsTable: run.migrationsTable }),
      }),
      "table"
    );
    const [after] = await client<{ pid: number }[]>`select pg_backend_pid() as pid`;
    if (closed || after?.pid !== session?.pid) {
      throw new Error("the connection holding the migration lock was lost; the migrations ran without the lock");
    }
  } catch (error) {
    if (signal?.aborted) throw new MigrationCancelled({ cause: error });
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
    // A cancelled run ends once its session has: its transaction rolled back, its lock released.
    await terminated;
    // Closing the connection releases the lock even when a migration fails.
    await client.end({ timeout: 5 });
  }
}

/**
 * Terminates a session from a connection of its own, waiting at most `TERMINATE_WAIT_MS` for it to
 * end. A database that cannot be reached is left to notice the closed client on its own.
 */
async function terminateBackend(databaseUrl: string, pid: number): Promise<void> {
  const killer = postgres(databaseUrl, { max: 1, connect_timeout: 5, idle_timeout: 0, onnotice: () => {} });
  try {
    await killer`select pg_terminate_backend(${pid}::int, ${TERMINATE_WAIT_MS}::bigint)`;
  } catch {
    // The run fails with MigrationCancelled either way; nothing is left for this call to do.
  } finally {
    await killer.end({ timeout: 1 });
  }
}

export async function runMigrations(databaseUrl: string): Promise<void> {
  const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));
  await migrateLocked(databaseUrl, { migrationsFolder, lock: MIGRATIONS_LOCK });
}
