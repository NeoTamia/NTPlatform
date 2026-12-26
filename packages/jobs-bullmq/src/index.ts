/**
 * BullMQ and Redis backend of the NTPlatform jobs port (`@neotamia/ntplatform-sdk/jobs`).
 *
 * ```ts
 * const backend = yield* makeBullmqJobs({ url: redisUrl, prefix: "my-host" });
 * // Give `backend.jobs` to plugins as the `Jobs` service, and call `backend.halt` when stopping.
 * ```
 *
 * @module
 */
export { makeBullmqJobs, type BullmqJobsOptions } from "./backend";
export { purgePluginJobs } from "./purge";
