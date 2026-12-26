import { jobsContract } from "@neotamia/ntplatform-test-utils/jobs-contract";
import { RedisClient } from "bun";
import { makeBullmqJobs } from "../../src";

const url = process.env.TEST_REDIS_URL;
if (!url) throw new Error("TEST_REDIS_URL is required");

// A prefix of this run only: the cleanup deletes nothing else.
const prefix = `ntplatform-test-${crypto.randomUUID()}`;

jobsContract({
  name: "bullmq",
  make: ({ gracePeriod, lease }) => makeBullmqJobs({ url, prefix, gracePeriod, lease }),
  cleanup: async () => {
    const client = new RedisClient(url);
    try {
      let cursor = "0";
      do {
        // oxlint-disable-next-line no-await-in-loop -- SCAN goes on from the cursor it returned.
        const [next, keys] = (await client.send("SCAN", [cursor, "MATCH", `${prefix}:*`, "COUNT", "500"])) as [
          string,
          string[],
        ];
        cursor = next;
        // oxlint-disable-next-line no-await-in-loop -- same.
        if (keys.length > 0) await client.send("DEL", keys);
      } while (cursor !== "0");
    } finally {
      client.close();
    }
  },
});
