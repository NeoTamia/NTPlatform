/**
 * The backend of the jobs port that `JOBS_BACKEND` chose, loaded with a dynamic import: a backend
 * that is not chosen is never loaded, nor what it depends on (BullMQ and its Redis client, for
 * `postgres` and `none`). A host that never chooses one need not install its package at all.
 *
 * @module
 */
import type { JobsBackend } from "@neotamia/ntplatform-sdk/jobs";
import type { Effect, Scope } from "effect";
import type { JobsEnv } from "./env";

/** How to open the chosen backend in the host's scope, once its storage is ready. */
export type JobsLayer = Effect.Effect<JobsBackend, never, Scope.Scope>;

/**
 * Loads the chosen backend's package and prepares its storage (the PostgreSQL backend's migrations,
 * under their advisory lock). `undefined` for `none`.
 */
export async function loadJobsBackend(env: JobsEnv, databaseUrl: string): Promise<JobsLayer | undefined> {
  switch (env.backend) {
    case "none":
      return undefined;
    case "postgres": {
      const { makePostgresJobs, runJobsMigrations } = await import("@neotamia/ntplatform-jobs-postgres");
      await runJobsMigrations(databaseUrl);
      return makePostgresJobs({ databaseUrl });
    }
    case "bullmq": {
      const { makeBullmqJobs } = await import("@neotamia/ntplatform-jobs-bullmq");
      return makeBullmqJobs({ url: env.redisUrl, prefix: env.prefix });
    }
  }
}
