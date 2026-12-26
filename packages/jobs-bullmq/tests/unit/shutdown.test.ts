import { expect, test } from "bun:test";
import { Plugin } from "@neotamia/ntplatform-sdk";
import { defineJob } from "@neotamia/ntplatform-sdk/jobs";
import { Effect, Exit, Schema, Scope } from "effect";
import { makeBullmqJobs } from "../../src";

test("closes within its grace periods when Redis accepts connections but never answers", async () => {
  // A server that takes the connection and stays silent: every command waits forever.
  const silent = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  try {
    const scope = Effect.runSync(Scope.make());
    const log = { info: () => {}, warn: () => {}, error: () => {} };
    const job = defineJob({ name: "idle", payload: Schema.Struct({}), handler: () => Effect.void });
    await Effect.runPromise(
      Effect.gen(function* () {
        const backend = yield* makeBullmqJobs({ url: `redis://127.0.0.1:${silent.port}`, gracePeriod: "200 millis" });
        const jobs = yield* backend.jobs.connect.pipe(Effect.provideService(Plugin, { id: "silent", log }));
        yield* jobs.work(job);
        // A queue too, as enqueueing makes one.
        yield* Effect.forkDetach(jobs.enqueue(job, {}));
      }).pipe(Scope.provide(scope))
    );
    await Bun.sleep(100);
    const started = performance.now();
    await Effect.runPromise(Scope.close(scope, Exit.void));
    // The worker, the queues and the connection: a few grace periods, never Redis's silence.
    expect(performance.now() - started).toBeLessThan(2_000);
  } finally {
    silent.stop(true);
  }
});
