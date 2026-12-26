/**
 * The real host (`src/index.ts`, as `bun run start` runs it), stopped with SIGTERM while a job
 * runs: the job goes back to its queue, and the next start runs it once more, to completion.
 */
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createTestDatabase, testDatabaseUrl } from "@neotamia/ntplatform-database/test-support";
import { runJobsMigrations } from "@neotamia/ntplatform-jobs-postgres";
import { RedisClient } from "bun";

const databaseUrl = testDatabaseUrl();
const redisUrl = process.env.TEST_REDIS_URL;
if (!redisUrl && process.env.CI) throw new Error("TEST_REDIS_URL is required in CI");

const api = resolve(import.meta.dir, "../..");
const pluginsDir = resolve(import.meta.dir, "../fixtures/plugins");
const work = await mkdtemp(join(tmpdir(), "ntplatform-jobs-shutdown-"));
const { client: sql } = await createTestDatabase();

afterAll(async () => {
  await sql`delete from ntplatform_jobs.jobs where plugin = 'jobs-probe'`;
  await sql.end();
  await rm(work, { recursive: true, force: true });
});

function freePort(): number {
  const listener = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = listener;
  listener.stop(true);
  return port;
}

async function lines(file: string): Promise<string[]> {
  const text = await readFile(file, "utf8").catch(() => "");
  return text.split("\n").filter(Boolean);
}

async function until(check: () => Promise<boolean>, what: string, timeout = 20_000): Promise<void> {
  const deadline = Date.now() + timeout;
  // oxlint-disable-next-line no-await-in-loop -- polling: one check after the other.
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    // oxlint-disable-next-line no-await-in-loop -- same.
    await Bun.sleep(50);
  }
}

/** Starts the host from its sources, with the probe plugin and the given jobs backend. */
function startHost(env: Record<string, string>) {
  return Bun.spawn(["bun", "src/index.ts"], {
    cwd: api,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      NODE_ENV: "test",
      DATABASE_URL: databaseUrl,
      API_HOST: "127.0.0.1",
      API_PORT: String(freePort()),
      PLUGINS_DIR: pluginsDir,
      PLUGINS_ALLOW_IDS: "jobs-probe",
      PLUGINS_WATCH: "false",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
}

/** Sends SIGTERM and waits for the exit, returning its code and how long it took. */
async function terminate(host: ReturnType<typeof startHost>) {
  const started = performance.now();
  host.kill("SIGTERM");
  const code = await Promise.race([host.exited, Bun.sleep(30_000).then(() => "timeout" as const)]);
  if (code === "timeout") host.kill("SIGKILL");
  return { code, elapsed: performance.now() - started, output: await new Response(host.stdout).text() };
}

const backends: { readonly name: string; readonly env: Record<string, string> }[] = [
  { name: "postgres", env: { JOBS_BACKEND: "postgres" } },
  ...(redisUrl
    ? [
        {
          name: "bullmq",
          env: { JOBS_BACKEND: "bullmq", REDIS_URL: redisUrl, JOBS_REDIS_PREFIX: `test-${crypto.randomUUID()}` },
        },
      ]
    : []),
];

describe.each(backends)("SIGTERM during a job ($name)", ({ name, env }) => {
  afterAll(async () => {
    if (name !== "bullmq" || !redisUrl) return;
    const client = new RedisClient(redisUrl);
    const keys = (await client.send("KEYS", [`${env.JOBS_REDIS_PREFIX}:*`])) as string[];
    if (keys.length > 0) await client.send("DEL", keys);
    client.close();
  });

  test("gives the job back, and the restarted host runs it once, to completion", async () => {
    await runJobsMigrations(databaseUrl);
    await sql`delete from ntplatform_jobs.jobs where plugin = 'jobs-probe'`;
    const out = join(work, `${name}.log`);

    const first = startHost({ ...env, JOBS_PROBE_OUT: out, JOBS_PROBE_SLEEP_MS: "600000" });
    await until(async () => (await lines(out)).includes("start 1"), "the job to start");
    const stopped = await terminate(first);
    expect(stopped.code).toBe(0);
    // The grace period (5 seconds), then the job is interrupted and given back: well within the
    // host's shutdown budget (15 seconds).
    expect(stopped.elapsed).toBeLessThan(15_000);
    expect(stopped.output).toContain('"event":"server.stopped"');
    expect(await lines(out)).toEqual(["start 1"]);
    if (name === "postgres") {
      const rows = await sql`select state, attempts from ntplatform_jobs.jobs where plugin = 'jobs-probe'`;
      expect(rows.map(({ state, attempts }) => ({ state, attempts }))).toEqual([{ state: "waiting", attempts: 0 }]);
    }

    const second = startHost({ ...env, JOBS_PROBE_OUT: out, JOBS_PROBE_SLEEP_MS: "50" });
    await until(async () => (await lines(out)).includes("done"), "the job to complete");
    // Long enough for a duplicate to show.
    await Bun.sleep(1_500);
    expect((await terminate(second)).code).toBe(0);
    // Same attempt again (the interrupted one did not count), then done, once.
    expect(await lines(out)).toEqual(["start 1", "start 1", "done"]);
    if (name === "postgres") {
      const rows = await sql`select state, attempts from ntplatform_jobs.jobs where plugin = 'jobs-probe'`;
      expect(rows.map(({ state, attempts }) => ({ state, attempts }))).toEqual([{ state: "completed", attempts: 1 }]);
    }
  }, 90_000);
});
