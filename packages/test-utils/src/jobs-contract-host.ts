/**
 * The child host of the contract's crash test: a backend's integration tests run a script that
 * calls {@link runCrashHost}, and the test kills it with SIGKILL while its job runs.
 *
 * @module
 */
import { appendFileSync } from "node:fs";
import { Plugin } from "@neotamia/ntplatform-sdk";
import { defineJob, type JobsBackend } from "@neotamia/ntplatform-sdk/jobs";
import { Effect, Schema, type Scope } from "effect";

/** Name of the job the child host runs until it is killed. */
export const CRASH_JOB = "crash";

/** Settings of the child host, the same as the contract's defaults. */
export const CRASH_HOST_OPTIONS = { gracePeriod: "300 millis", lease: "2 seconds" } as const;

/**
 * Works the plugin `CONTRACT_PLUGIN`'s `crash` job, which writes `start <attempt>` to
 * `CONTRACT_OUT` and never ends. Runs until the process is killed.
 */
export function runCrashHost(
  make: (options: typeof CRASH_HOST_OPTIONS) => Effect.Effect<JobsBackend, never, Scope.Scope>
): Promise<never> {
  const plugin = process.env.CONTRACT_PLUGIN ?? "";
  const out = process.env.CONTRACT_OUT ?? "";
  const crash = defineJob({
    name: CRASH_JOB,
    payload: Schema.Struct({}),
    handler: (_, { attempt }) =>
      Effect.sync(() => appendFileSync(out, `start ${attempt}\n`)).pipe(Effect.andThen(Effect.never)),
  });
  const silent = { info: () => {}, warn: () => {}, error: () => {} };
  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const backend = yield* make(CRASH_HOST_OPTIONS);
        const jobs = yield* backend.jobs.connect.pipe(Effect.provideService(Plugin, { id: plugin, log: silent }));
        yield* jobs.work(crash);
        return yield* Effect.never;
      })
    )
  );
}
