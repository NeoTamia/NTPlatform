# @neotamia/ntplatform-jobs-postgres

PostgreSQL backend of the NTPlatform jobs port (`@neotamia/ntplatform-sdk/jobs`): queues,
retries with backoff, timeouts, per-queue rate limits, flows and cron schedules, with no Redis.
Jobs live in the `ntplatform_jobs` schema, each row tied to its plugin's id.

```ts
import { makePostgresJobs, runJobsMigrations } from "@neotamia/ntplatform-jobs-postgres";

await runJobsMigrations(databaseUrl); // under an advisory lock, before serving traffic
const backend = yield * makePostgresJobs({ databaseUrl }); // in the host's scope
// Give `backend.jobs` to the plugin manager as the `Jobs` service; call `backend.halt` on shutdown.
```

Workers take jobs with `FOR UPDATE SKIP LOCKED` and hold them with a renewed lease. Peers:
`effect` and `drizzle-orm`.
