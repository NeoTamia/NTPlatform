/**
 * PostgreSQL backend of the NTPlatform jobs port (`@neotamia/ntplatform-sdk/jobs`): no Redis.
 *
 * ```ts
 * await runJobsMigrations(databaseUrl);
 * const backend = yield* makePostgresJobs({ databaseUrl });
 * // Give `backend.jobs` to plugins as the `Jobs` service, and call `backend.halt` when stopping.
 * ```
 *
 * @module
 */
export { JOBS_RETENTION_LOCK, makePostgresJobs, type PostgresJobsOptions } from "./backend";
export {
  JOBS_MIGRATIONS_LOCK,
  JOBS_MIGRATIONS_TABLE,
  runJobsMigrations,
  type JobsMigrationOptions,
} from "./migrations";
export { purgePluginJobs } from "./purge";
export { JOBS_SCHEMA } from "./schema";
