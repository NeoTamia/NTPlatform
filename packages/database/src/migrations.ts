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

/**
 * How often the migration session checks, while a statement runs, that its client is still there,
 * in milliseconds. Without it, a session whose client went away (a cancelled run whose termination
 * failed, a process that exited) keeps its locks until the statement ends.
 */
const CLIENT_CHECK_INTERVAL_MS = 1_000;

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
 * How the session of a cancelled run was ended: `terminated` by `pg_terminate_backend`, which
 * waited for it, or found it already gone; `none` when the run had no session yet. `refused` (the function returned false)
 * and `unreachable` (no connection to run it on) leave the session to notice its closed client,
 * within `CLIENT_CHECK_INTERVAL_MS` while a statement runs: it then rolls back and lets go of its
 * locks, but after the run rejected.
 */
export type Termination = "terminated" | "none" | "refused" | "unreachable";

/**
 * The run was cancelled through its signal. Unless it committed just before (the abort then came
 * between the commit and the run's return), nothing it applied in its transaction is kept. With a
 * `termination` of `terminated` or `none`, its session and the locks it held are already gone.
 */
export class MigrationCancelled extends Error {
  constructor(
    readonly termination: Termination,
    options?: ErrorOptions
  ) {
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
 * closes its connection, and another connection terminates the migration session with
 * `pg_terminate_backend`, waiting for it to end. Postgres then rolls back the open transaction, so
 * no migration is left half applied, and releases the advisory lock. A cancel request
 * (`pg_cancel_backend`) would not wait for the session to end. When the termination cannot run
 * (no connection left for the role, or the server's `max_connections` reached), the session still
 * notices its closed client within `CLIENT_CHECK_INTERVAL_MS`, and ends the same way; the error's
 * `termination` says which happened. A run whose commit went through before the session ended
 * stays applied, whether the run resolves or, aborted between the commit and its return, rejects.
 *
 * @throws LockWaitTimeout when a lock is not acquired within `lockTimeout`.
 * @throws MigrationCancelled when `signal` aborted the run.
 * @throws Error when the connection that held the lock was lost: the lock did not hold.
 */
export async function migrateLocked(databaseUrl: string, run: MigrationRun): Promise<void> {
  const { signal } = run;
  if (signal?.aborted) throw new MigrationCancelled("none");
  const lockTimeout = Math.max(1, Math.trunc(run.lockTimeout ?? DEFAULT_LOCK_TIMEOUT_MS));
  let closed = false;
  let lockAcquired = false;
  // A dedicated single connection holds the session lock across Drizzle's migration transaction.
  const client = postgres(databaseUrl, {
    max: 1,
    max_lifetime: 0,
    idle_timeout: 0,
    onnotice: () => {},
    // A new session would not hold the lock: end the pool instead of letting postgres.js reconnect.
    onclose: () => {
      closed = true;
      void client.end({ timeout: 0 });
    },
    ...(run.searchPath === undefined ? {} : { connection: { search_path: run.searchPath } }),
  });
  /** The session to terminate, once known, and the termination once started. */
  let session: Session | undefined;
  let terminated: Promise<Termination> | undefined;
  const cancel = () => {
    // No query from now on: postgres.js would otherwise reconnect, on a session without the lock.
    // A session that has not answered yet sees its client gone, and holds no lock.
    void client.end({ timeout: 0 });
    if (session !== undefined) terminated ??= terminateBackend(databaseUrl, session);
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
    session = await currentSession(client);
    // `SET` takes no parameters; both values are integers.
    await client.unsafe(`set lock_timeout = ${lockTimeout}`);
    await client.unsafe(`set client_connection_check_interval = ${CLIENT_CHECK_INTERVAL_MS}`);
    if (run.migrationsSchema !== undefined && run.lock !== MIGRATIONS_LOCK) {
      await waitFor(client`select pg_advisory_lock(${MIGRATIONS_LOCK})`);
      await client`create schema if not exists ${client(run.migrationsSchema)}`;
      await client`select pg_advisory_unlock(${MIGRATIONS_LOCK})`;
    }
    await waitFor(
      typeof run.lock === "number"
        ? client`select pg_advisory_lock(${run.lock})`
        : client`select pg_advisory_lock(${run.lock[0]}, ${run.lock[1]})`
    );
    lockAcquired = true;
    const locked = await currentSession(client);
    session = locked;
    closed = false;
    await run.onLocked?.(locked.pid);
    await waitFor(
      migrate(drizzle({ client }), {
        migrationsFolder: run.migrationsFolder,
        ...(run.migrationsSchema === undefined ? {} : { migrationsSchema: run.migrationsSchema }),
        ...(run.migrationsTable === undefined ? {} : { migrationsTable: run.migrationsTable }),
      }),
      "table"
    );
    const [after] = await client<{ pid: number }[]>`select pg_backend_pid() as pid`;
    if (closed || after?.pid !== locked.pid) {
      throw new Error("the connection holding the migration lock was lost; the migrations ran without the lock");
    }
  } catch (error) {
    if (closed && lockAcquired && !signal?.aborted) {
      // onclose ended the pool (see above): the session that held the lock is gone, and the
      // driver's own error would not say the lock did not hold.
      throw new Error("the connection holding the migration lock was lost", { cause: error });
    }
    if (!signal?.aborted) throw error;
    // A cancelled run ends once its session has: its transaction rolled back, its lock released.
    throw new MigrationCancelled((await terminated) ?? "none", { cause: error });
  } finally {
    signal?.removeEventListener("abort", cancel);
    await terminated;
    // Closing the connection releases the lock even when a migration fails.
    await client.end({ timeout: 5 });
  }
}

/** A server session, told apart from a later one that reuses its pid by when it started. */
interface Session {
  readonly pid: number;
  readonly startedAt: string;
}

async function currentSession(client: postgres.Sql): Promise<Session> {
  const [row] = await client<{ pid: number; startedAt: string }[]>`
    select pid, backend_start::text as "startedAt" from pg_stat_activity where pid = pg_backend_pid()`;
  if (!row) throw new Error("the migration session is not in pg_stat_activity");
  return row;
}

/**
 * Terminates a session from a connection of its own, waiting at most `TERMINATE_WAIT_MS` for it to
 * end. Only that session: once it ended, its pid may name another one.
 */
async function terminateBackend(databaseUrl: string, session: Session): Promise<Termination> {
  const killer = postgres(databaseUrl, { max: 1, connect_timeout: 5, idle_timeout: 0, onnotice: () => {} });
  try {
    const rows = await killer<{ terminated: boolean }[]>`
      select pg_terminate_backend(pid, ${TERMINATE_WAIT_MS}::bigint) as terminated
      from pg_stat_activity where pid = ${session.pid}::int and backend_start::text = ${session.startedAt}`;
    // No row: the session already ended.
    return rows.every(row => row.terminated) ? "terminated" : "refused";
  } catch {
    return "unreachable";
  } finally {
    await killer.end({ timeout: 1 });
  }
}

export async function runMigrations(databaseUrl: string): Promise<void> {
  const migrationsFolder = fileURLToPath(new URL("../migrations", import.meta.url));
  await migrateLocked(databaseUrl, { migrationsFolder, lock: MIGRATIONS_LOCK });
}
