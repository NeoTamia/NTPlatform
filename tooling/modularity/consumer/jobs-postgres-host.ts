// A minimal host of a project that installed the core, the SDK and the PostgreSQL jobs backend from
// npm: it registers a plugin that requires `Jobs` and opens its client. Opening it runs no query.
import { PluginManager } from "@neotamia/ntplatform-core";
import { makePostgresJobs } from "@neotamia/ntplatform-jobs-postgres";
import { definePlugin } from "@neotamia/ntplatform-sdk";
import { Jobs, connectJobs } from "@neotamia/ntplatform-sdk/jobs";
import { Context, Effect, Layer } from "effect";

const probe = definePlugin({
  id: "probe",
  name: "Probe",
  requires: [Jobs],
  enable: Effect.asVoid(connectJobs),
});

const manager = Layer.unwrap(
  Effect.gen(function* () {
    const backend = yield* makePostgresJobs({ databaseUrl: process.env.DATABASE_URL ?? "" });
    return PluginManager.layer({ services: Context.make(Jobs, backend.jobs) });
  })
);

const state = await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const plugins = yield* PluginManager;
      yield* plugins.register(probe);
      yield* plugins.enableAll;
      return (yield* plugins.status("probe")).state;
    }).pipe(Effect.provide(manager))
  )
);
if (state !== "enabled") throw new Error(`probe is ${state}`);
console.info("modularity consumer: probe enabled on the PostgreSQL jobs backend");
