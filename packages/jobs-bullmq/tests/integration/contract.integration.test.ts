import { fileURLToPath } from "node:url";
import { jobsContract } from "@neotamia/ntplatform-test-utils/jobs-contract";
import { RedisClient } from "bun";
import { makeBullmqJobs } from "../../src";

const url = process.env.TEST_REDIS_URL;
if (!url) throw new Error("TEST_REDIS_URL is required");

/** The Redis URL, through a local port when one is given. */
function via(port: number | undefined): string {
  if (port === undefined) return url ?? "";
  const through = new URL(url ?? "");
  through.hostname = "127.0.0.1";
  through.port = String(port);
  return through.href;
}

// A prefix of this run only: the cleanup deletes nothing else.
const prefix = `ntplatform-test-${crypto.randomUUID()}`;

jobsContract({
  name: "bullmq",
  make: ({ gracePeriod, lease, through }) => makeBullmqJobs({ url: via(through), prefix, gracePeriod, lease }),
  upstream: { hostname: new URL(url).hostname, port: Number(new URL(url).port || "6379") },
  // The lock gone, the holder can no longer renew it, and another worker's stall check takes the job.
  expireLease: async (plugin, job, id) => {
    const client = new RedisClient(url);
    try {
      await client.send("DEL", [`${prefix}:${plugin}:${job}:${id}:lock`]);
    } finally {
      client.close();
    }
  },
  holderLease: "2 seconds",
  crashHost: fileURLToPath(new URL("crash-host.ts", import.meta.url)),
  crashHostEnv: { CONTRACT_PREFIX: prefix },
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
