import { fileURLToPath } from "node:url";
import { createDatabase } from "@neotamia/ntplatform-database";
import { testDatabaseUrl } from "@neotamia/ntplatform-database/test-support";
import { jobsContract } from "@neotamia/ntplatform-test-utils/jobs-contract";
import { Effect } from "effect";
import { JOBS_SCHEMA, makePostgresJobs, runJobsMigrations } from "../../src";

const databaseUrl = testDatabaseUrl();
await runJobsMigrations(databaseUrl);
const { client } = createDatabase(databaseUrl);

jobsContract({
  name: "postgres",
  make: ({ gracePeriod, lease }) =>
    makePostgresJobs({ databaseUrl, gracePeriod, lease, pollInterval: "100 millis" }).pipe(Effect.orDie),
  // What another host's stall check does once the lease expired: the job waits again, unlocked.
  expireLease: async (plugin, job, id) => {
    await client.unsafe(
      `update "${JOBS_SCHEMA}".jobs set state = 'waiting', lock_token = null, locked_until = null,
        attempts = attempts - 1, stalls = stalls + 1 where plugin = $1 and queue = $2 and id = $3`,
      [plugin, job, Number(id)]
    );
  },
  crashHost: fileURLToPath(new URL("crash-host.ts", import.meta.url)),
  cleanup: () => client.end(),
});
