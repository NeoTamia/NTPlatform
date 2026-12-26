# @neotamia/ntplatform-jobs-bullmq

BullMQ backend of the NTPlatform jobs port (`@neotamia/ntplatform-sdk/jobs`), on Bun's built-in
Redis client: neither `ioredis` nor another Redis driver is installed.

```ts
import { makeBullmqJobs } from "@neotamia/ntplatform-jobs-bullmq";

const backend = yield * makeBullmqJobs({ url: redisUrl, prefix: "my-host" }); // in the host's scope
// Give `backend.jobs` to the plugin manager as the `Jobs` service; call `backend.halt` on shutdown.
```

A plugin's queues live under `<prefix>:<plugin id>`. Rate limits use BullMQ's limiter (a quota
shared by key is counted in a key of its own, with the same window), flows its `FlowProducer` and
cron schedules its job schedulers. Every wait on Redis while stopping is bounded by the grace
period. `purgePluginJobs(url, pluginId, prefix)` deletes what an uninstalled plugin left. Peer:
`effect`.
