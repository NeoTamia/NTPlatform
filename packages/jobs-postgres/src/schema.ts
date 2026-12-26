/**
 * Tables of the PostgreSQL jobs backend, in the host's own schema `ntplatform_jobs`. Every row
 * names the plugin it belongs to: the backend only ever reads and writes the calling plugin's rows.
 *
 * @module
 */
import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/** Postgres schema of the backend. Plugin schemas start with `plugin_`: never this one. */
export const JOBS_SCHEMA = "ntplatform_jobs";

/** Exported so that drizzle-kit creates the schema in the first migration. */
export const schema = pgSchema(JOBS_SCHEMA);

/** `waiting` covers delayed jobs and retries: a job runs once `run_at` is past. */
export const jobState = schema.enum("job_state", ["waiting", "active", "waiting-children", "completed", "failed"]);

export const jobs = schema.table(
  "jobs",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    plugin: text("plugin").notNull(),
    /** The job's name: one queue per job. */
    queue: text("queue").notNull(),
    key: text("key"),
    state: jobState("state").notNull(),
    payload: jsonb("payload").notNull(),
    result: jsonb("result"),
    /** Type of what the last failed attempt failed with (see `errorType`): never its message. */
    errorType: text("error_type"),
    /** Attempts started, the running one included; a released or stalled attempt is given back. */
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull(),
    backoffType: text("backoff_type").notNull(),
    backoffMs: integer("backoff_ms").notNull(),
    maxBackoffMs: integer("max_backoff_ms").notNull(),
    /** Times a host lost the job without finishing it (its lease expired). */
    stalls: integer("stalls").notNull().default(0),
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    /** Set while `active`: only the holder of the token may finish or release the attempt. */
    lockToken: uuid("lock_token"),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    parentId: bigint("parent_id", { mode: "number" }).references((): AnyPgColumn => jobs.id, { onDelete: "cascade" }),
    /** Children not finished yet, while `waiting-children`. */
    pendingChildren: integer("pending_children").notNull().default(0),
    /** What a child that fails for good does to this job: `fail` or `ignore`. */
    onChildFailure: text("on_child_failure").notNull().default("fail"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  table => [
    uniqueIndex("jobs_key_unique")
      .on(table.plugin, table.queue, table.key)
      .where(sql`${table.key} is not null`),
    index("jobs_ready_idx")
      .on(table.plugin, table.queue, table.runAt, table.id)
      .where(sql`${table.state} = 'waiting'`),
    index("jobs_leases_idx")
      .on(table.plugin, table.queue, table.lockedUntil)
      .where(sql`${table.state} = 'active'`),
    index("jobs_parent_idx").on(table.parentId),
    index("jobs_finished_idx")
      .on(table.finishedAt)
      .where(sql`${table.parentId} is null and ${table.state} in ('completed', 'failed')`),
  ]
);

/** The window of each rate limit: a queue's own, or a quota its plugin's jobs share by key. */
export const rateLimits = schema.table(
  "rate_limits",
  {
    plugin: text("plugin").notNull(),
    limiter: text("limiter").notNull(),
    windowStartedAt: timestamp("window_started_at", { withTimezone: true }),
    windowCount: integer("window_count").notNull().default(0),
  },
  table => [primaryKey({ columns: [table.plugin, table.limiter] })]
);

export const schedules = schema.table(
  "schedules",
  {
    plugin: text("plugin").notNull(),
    queue: text("queue").notNull(),
    name: text("name").notNull(),
    cron: text("cron").notNull(),
    timezone: text("timezone").notNull(),
    payload: jsonb("payload").notNull(),
    maxAttempts: integer("max_attempts").notNull(),
    backoffType: text("backoff_type").notNull(),
    backoffMs: integer("backoff_ms").notNull(),
    maxBackoffMs: integer("max_backoff_ms").notNull(),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }).notNull(),
  },
  table => [primaryKey({ columns: [table.plugin, table.queue, table.name] })]
);
