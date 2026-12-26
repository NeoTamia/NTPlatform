/**
 * The real host loads the jobs backend it is told to, and nothing of the others: with
 * `JOBS_BACKEND=postgres` (or `none`), neither BullMQ nor a Redis client is ever resolved.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { testDatabaseUrl } from "@neotamia/ntplatform-database/test-support";

const databaseUrl = testDatabaseUrl();
const redisUrl = process.env.TEST_REDIS_URL;
if (!redisUrl && process.env.CI) throw new Error("TEST_REDIS_URL is required in CI");
const api = resolve(import.meta.dir, "../..");
const work = await mkdtemp(join(tmpdir(), "ntplatform-jobs-modularity-"));

afterAll(() => rm(work, { recursive: true, force: true }));

/** BullMQ, its Redis clients, and the backend package that brings them. */
const REDIS_SIDE = /^(bullmq|ioredis|redis|@valkey\/valkey-glide)(\/|$)|ntplatform-jobs-bullmq/u;

/** Starts the host until it listens, stops it, and returns what it resolved. */
async function resolutions(env: Record<string, string>): Promise<string[]> {
  const out = join(work, `${env.JOBS_BACKEND}.txt`);
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const port = String(listener.port);
  listener.stop(true);
  const host = Bun.spawn(["bun", "--preload", "./tests/fixtures/record-resolutions.ts", "src/index.ts"], {
    cwd: api,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      NODE_ENV: "test",
      DATABASE_URL: databaseUrl,
      API_HOST: "127.0.0.1",
      API_PORT: port,
      RESOLUTIONS_OUT: out,
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const reader = host.stdout.getReader();
  let output = "";
  while (!output.includes('"event":"server.started"')) {
    // oxlint-disable-next-line no-await-in-loop -- reads the host's output as it comes.
    const chunk = await Promise.race([reader.read(), Bun.sleep(20_000).then(() => undefined)]);
    if (chunk === undefined || chunk.done) throw new Error(`the host did not start: ${output}`);
    output += new TextDecoder().decode(chunk.value);
  }
  host.kill("SIGTERM");
  expect(await host.exited).toBe(0);
  return (await readFile(out, "utf8")).split("\n");
}

test("a host on PostgreSQL resolves neither BullMQ nor a Redis client", async () => {
  const resolved = await resolutions({ JOBS_BACKEND: "postgres" });
  expect(resolved).toContain("@neotamia/ntplatform-jobs-postgres");
  expect(resolved.filter(each => REDIS_SIDE.test(each))).toEqual([]);
}, 30_000);

test("a host without jobs resolves no backend at all", async () => {
  const resolved = await resolutions({ JOBS_BACKEND: "none" });
  expect(resolved.filter(each => REDIS_SIDE.test(each) || each.includes("ntplatform-jobs-"))).toEqual([]);
}, 30_000);

// The recorder works: the same host on BullMQ shows it.
test.skipIf(!redisUrl)(
  "a host on BullMQ resolves it",
  async () => {
    const resolved = await resolutions({
      JOBS_BACKEND: "bullmq",
      REDIS_URL: redisUrl ?? "",
      JOBS_REDIS_PREFIX: `test-${crypto.randomUUID()}`,
    });
    expect(resolved).toContain("bullmq");
    expect(resolved.filter(each => /^ioredis(\/|$)/u.test(each))).toEqual([]);
  },
  30_000
);
