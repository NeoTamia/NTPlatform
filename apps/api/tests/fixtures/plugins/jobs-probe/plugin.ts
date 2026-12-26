/**
 * Plugin of the shutdown test: one slow job, enqueued once (its key) whenever the plugin starts.
 * Each attempt writes `start <attempt>` to `JOBS_PROBE_OUT`, waits `JOBS_PROBE_SLEEP_MS`, then
 * writes `done`.
 */
import { appendFileSync } from "node:fs";
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Jobs, connectJobs, defineJob } from "@neotamia/ntplatform-sdk/jobs";
import { Duration, Effect, Schema } from "effect";

const out = process.env.JOBS_PROBE_OUT ?? "";
const sleep = Duration.millis(Number(process.env.JOBS_PROBE_SLEEP_MS ?? "0"));
const write = (line: string) => Effect.sync(() => appendFileSync(out, `${line}\n`));

const slow = defineJob({
  name: "slow",
  payload: Schema.Struct({}),
  // A single attempt: a shutdown that counted as one would leave none for the restart.
  attempts: 1,
  timeout: "5 minutes",
  handler: (_, { attempt }) =>
    write(`start ${attempt}`).pipe(Effect.andThen(Effect.sleep(sleep)), Effect.andThen(write("done"))),
});

export default definePlugin({
  id: "jobs-probe",
  name: "Jobs probe",
  requires: [Jobs],
  enable: Effect.gen(function* () {
    const jobs = yield* connectJobs;
    yield* jobs.work(slow);
    yield* jobs.enqueue(slow, {}, { key: "probe" });
  }),
});
