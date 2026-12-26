/**
 * The backend of the jobs port that `JOBS_BACKEND` chose, loaded with a dynamic import: a backend
 * that is not chosen is never loaded, nor what it depends on (BullMQ and its Redis client, for
 * `postgres` and `none`). A host need not install the packages of the backends it never chooses;
 * the API image installs only those of its `JOBS_BACKENDS` build argument.
 *
 * @module
 */
import type { JobsBackend } from "@neotamia/ntplatform-sdk/jobs";
import { Data, type Effect, type Scope } from "effect";
import type { JobsEnv } from "./env";

/** How to open the chosen backend in the host's scope, once its storage is ready. */
export type JobsLayer = Effect.Effect<JobsBackend, never, Scope.Scope>;

/** The package of each backend. */
export const JOBS_PACKAGES = {
  postgres: "@neotamia/ntplatform-jobs-postgres",
  bullmq: "@neotamia/ntplatform-jobs-bullmq",
} as const;

/**
 * `JOBS_BACKEND` chose a backend whose package is not installed: the production image ships only
 * the backends of its `JOBS_BACKENDS` build argument.
 */
export class JobsBackendNotInstalled extends Data.TaggedError("JobsBackendNotInstalled")<{
  readonly backend: keyof typeof JOBS_PACKAGES;
  readonly packageName: string;
}> {
  override get message(): string {
    return `JOBS_BACKEND=${this.backend} needs ${this.packageName}, which is not installed`;
  }
}

/** Whether `error` says that `specifier` itself cannot be found (not one of its own imports). */
function isMissing(error: unknown, specifier: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "specifier" in error &&
    error.specifier === specifier &&
    "code" in error &&
    error.code === "ERR_MODULE_NOT_FOUND"
  );
}

/** Imports a backend's package, or fails with {@link JobsBackendNotInstalled} when it is not installed. */
export async function importBackend<A>(backend: keyof typeof JOBS_PACKAGES, load: () => Promise<A>): Promise<A> {
  try {
    return await load();
  } catch (error) {
    if (isMissing(error, JOBS_PACKAGES[backend])) {
      throw new JobsBackendNotInstalled({ backend, packageName: JOBS_PACKAGES[backend] });
    }
    throw error;
  }
}

/**
 * Loads the chosen backend's package and prepares its storage (the PostgreSQL backend's migrations,
 * under their advisory lock). `undefined` for `none`.
 *
 * @throws JobsBackendNotInstalled when the chosen backend's package is not installed.
 */
export async function loadJobsBackend(env: JobsEnv, databaseUrl: string): Promise<JobsLayer | undefined> {
  switch (env.backend) {
    case "none":
      return undefined;
    case "postgres": {
      const { makePostgresJobs, runJobsMigrations } = await importBackend(
        "postgres",
        () => import("@neotamia/ntplatform-jobs-postgres")
      );
      await runJobsMigrations(databaseUrl);
      return makePostgresJobs({ databaseUrl });
    }
    case "bullmq": {
      const { makeBullmqJobs } = await importBackend("bullmq", () => import("@neotamia/ntplatform-jobs-bullmq"));
      return makeBullmqJobs({ url: env.redisUrl, prefix: env.prefix });
    }
  }
}
