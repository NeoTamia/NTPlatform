import { RedisClient } from "bun";

/**
 * Deletes every key the backend keeps for a plugin, `<prefix>:<plugin id>:*`: its queues, jobs,
 * schedulers and rate limits. For a plugin uninstalled for good; run it once no host works the
 * plugin any more. `prefix` is the backend's (`ntplatform` by default).
 */
export async function purgePluginJobs(url: string, pluginId: string, prefix = "ntplatform"): Promise<void> {
  const client = new RedisClient(url);
  try {
    let cursor = "0";
    do {
      // oxlint-disable-next-line no-await-in-loop -- SCAN goes on from the cursor it returned.
      const [next, keys] = (await client.send("SCAN", [
        cursor,
        "MATCH",
        `${prefix}:${pluginId}:*`,
        "COUNT",
        "500",
      ])) as [string, string[]];
      cursor = next;
      // oxlint-disable-next-line no-await-in-loop -- same.
      if (keys.length > 0) await client.send("UNLINK", keys);
    } while (cursor !== "0");
  } finally {
    client.close();
  }
}
