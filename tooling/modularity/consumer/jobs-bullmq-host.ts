// A project that installed the BullMQ jobs backend from npm: loading it needs no Redis driver.
import { makeBullmqJobs } from "@neotamia/ntplatform-jobs-bullmq";

if (typeof makeBullmqJobs !== "function") throw new Error("the BullMQ backend did not load");
console.info("modularity consumer: BullMQ jobs backend loaded");
