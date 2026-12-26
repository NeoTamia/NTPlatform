// The contract's crash test runs this host, then kills it.
import { runCrashHost } from "@neotamia/ntplatform-test-utils/jobs-contract-host";
import { makeBullmqJobs } from "../../src";

const url = process.env.TEST_REDIS_URL ?? "";
const prefix = process.env.CONTRACT_PREFIX ?? "";
await runCrashHost(options => makeBullmqJobs({ url, prefix, ...options }));
