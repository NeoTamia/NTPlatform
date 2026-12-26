import { testDatabaseUrl } from "@neotamia/ntplatform-database/test-support";
import { jobsContract } from "@neotamia/ntplatform-test-utils/jobs-contract";
import { Effect } from "effect";
import { makePostgresJobs, runJobsMigrations } from "../../src";

const databaseUrl = testDatabaseUrl();
await runJobsMigrations(databaseUrl);

jobsContract({
  name: "postgres",
  make: ({ gracePeriod, lease }) =>
    makePostgresJobs({ databaseUrl, gracePeriod, lease, pollInterval: "100 millis" }).pipe(Effect.orDie),
});
