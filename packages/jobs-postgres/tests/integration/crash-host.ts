// The contract's crash test runs this host, then kills it.
import { testDatabaseUrl } from "@neotamia/ntplatform-database/test-support";
import { runCrashHost } from "@neotamia/ntplatform-test-utils/jobs-contract-host";
import { Effect } from "effect";
import { makePostgresJobs } from "../../src";

const databaseUrl = testDatabaseUrl();
await runCrashHost(options =>
  makePostgresJobs({ databaseUrl, ...options, pollInterval: "100 millis" }).pipe(Effect.orDie)
);
