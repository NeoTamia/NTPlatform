import { afterAll, expect, test } from "bun:test";
import { createDatabase } from "@neotamia/ntplatform-database";
import { testDatabaseUrl } from "@neotamia/ntplatform-database/test-support";
import { connect, createServer, type Socket } from "node:net";
import { defineJob } from "@neotamia/ntplatform-sdk/jobs";
import {
  eventually,
  openHost,
  testPluginId,
  type JobsContractTarget,
} from "@neotamia/ntplatform-test-utils/jobs-contract";
import { Duration, Effect, Schema } from "effect";
import { JOBS_RETENTION_LOCK, JOBS_SCHEMA, makePostgresJobs, purgePluginJobs, runJobsMigrations } from "../../src";

const databaseUrl = testDatabaseUrl();
await runJobsMigrations(databaseUrl);
const { client } = createDatabase(databaseUrl);
afterAll(() => client.end());

/** Hosts that poll every 10 seconds: only a notification wakes them sooner. */
const slowPolling: JobsContractTarget = {
  name: "postgres, slow polling",
  make: ({ gracePeriod, lease }) =>
    makePostgresJobs({ databaseUrl, gracePeriod, lease, pollInterval: "10 seconds" }).pipe(Effect.orDie),
  expireLease: () => Promise.resolve(),
  upstream: { hostname: "", port: 0 },
  crashHost: "",
};

test("a job enqueued on one host wakes the workers of another at once", async () => {
  const [producer, consumer] = await Promise.all([openHost(slowPolling), openHost(slowPolling)]);
  try {
    const id = testPluginId();
    const [a, b] = await Promise.all([producer.plugin(id), consumer.plugin(id)]);
    let startedAt = 0;
    const ping = defineJob({
      name: "ping",
      payload: Schema.Struct({}),
      handler: () => Effect.sync(() => (startedAt = performance.now())),
    });
    await b.run(b.jobs.work(ping));
    // The consumer's first look at the queue is over: it now sleeps for its poll interval.
    await Bun.sleep(300);
    const enqueuedAt = performance.now();
    await a.run(a.jobs.enqueue(ping, {}));
    await eventually(() => (startedAt > 0 ? true : undefined), { timeout: 5_000, what: "the consumer to start" });
    expect(startedAt - enqueuedAt).toBeLessThan(2_000);
  } finally {
    await Promise.all([producer.close(), consumer.close()]);
  }
}, 20_000);

test("purgePluginJobs deletes a plugin's jobs, rate limits and schedules, and nothing else", async () => {
  const host = await openHost(slowPolling);
  try {
    const [gone, kept] = await Promise.all([host.plugin(), host.plugin()]);
    const job = defineJob({
      name: "kept-or-gone",
      payload: Schema.Struct({}),
      rateLimit: { limit: 1, interval: "1 second" },
      handler: () => Effect.void,
    });
    for (const plugin of [gone, kept]) {
      // oxlint-disable-next-line no-await-in-loop -- two plugins, one after the other.
      await plugin.run(
        Effect.all([
          plugin.jobs.enqueue(job, {}, { delay: "1 hour" }),
          plugin.jobs.schedule(job, { name: "hourly", cron: "0 * * * *", payload: {} }),
          plugin.jobs.work(job),
        ])
      );
    }
    await purgePluginJobs(databaseUrl, gone.id);
    const counts = async (plugin: string) => {
      const [row] = await client.unsafe<{ jobs: number; limits: number; schedules: number }[]>(
        `select (select count(*)::int from "${JOBS_SCHEMA}".jobs where plugin = $1) as jobs,
          (select count(*)::int from "${JOBS_SCHEMA}".rate_limits where plugin = $1) as limits,
          (select count(*)::int from "${JOBS_SCHEMA}".schedules where plugin = $1) as schedules`,
        [plugin]
      );
      return row;
    };
    expect(await counts(gone.id)).toEqual({ jobs: 0, limits: 0, schedules: 0 });
    expect(await counts(kept.id)).toEqual({ jobs: 1, limits: 1, schedules: 1 });
  } finally {
    await host.close();
  }
});

test("the retention deletes finished jobs by batches, all of them in one round", async () => {
  const plugin = testPluginId();
  await client.unsafe(
    `insert into "${JOBS_SCHEMA}".jobs (plugin, queue, state, payload, max_attempts, backoff_type, backoff_ms,
       max_backoff_ms, finished_at)
     select $1, 'old', 'completed', '{}'::jsonb, 1, 'fixed', 1, 1, now() - interval '1 hour'
     from generate_series(1, 2500)`,
    [plugin]
  );
  const remaining = async () => {
    const [row] = await client.unsafe<{ left: number }[]>(
      `select count(*)::int as left from "${JOBS_SCHEMA}".jobs where plugin = $1`,
      [plugin]
    );
    return row?.left ?? -1;
  };
  expect(await remaining()).toBe(2500);
  // Two hosts start their first round together: one deletes, the other leaves it to it.
  const hosts = await Promise.all(
    [1, 2].map(() =>
      openHost({
        ...slowPolling,
        make: options => makePostgresJobs({ databaseUrl, ...options, retention: "1 minute" }).pipe(Effect.orDie),
      })
    )
  );
  try {
    await eventually(async () => ((await remaining()) === 0 ? true : undefined), {
      timeout: 10_000,
      what: "the purge",
    });
  } finally {
    await Promise.all(hosts.map(each => each.close()));
  }
});

test("the retention keeps a flow until every descendant is terminal, then purges it", async () => {
  const plugin = testPluginId();
  const insert = async (queue: string, state: string, parentId: number | null, finished: boolean) => {
    const [row] = await client.unsafe<{ id: number }[]>(
      `insert into "${JOBS_SCHEMA}".jobs (plugin, queue, state, payload, max_attempts, backoff_type, backoff_ms,
         max_backoff_ms, parent_id, finished_at)
       values ($1, $2, $3, '{}'::jsonb, 1, 'fixed', 1, 1, $4,
         case when $5 then now() - interval '1 hour' else null end)
       returning id::int`,
      [plugin, queue, state, parentId, finished]
    );
    if (!row) throw new Error("the test job was not inserted");
    return row.id;
  };
  const activeRoot = await insert("active-root", "completed", null, true);
  const activeParent = await insert("active-parent", "failed", activeRoot, true);
  const active = await insert("active", "active", activeParent, false);
  const waitingRoot = await insert("waiting-root", "failed", null, true);
  const waitingParent = await insert("waiting-parent", "completed", waitingRoot, true);
  const waiting = await insert("waiting", "waiting", waitingParent, false);
  const waitingChildrenRoot = await insert("waiting-children-root", "failed", null, true);
  const waitingChildrenParent = await insert("waiting-children-parent", "completed", waitingChildrenRoot, true);
  const waitingChildren = await insert("waiting-children", "waiting-children", waitingChildrenParent, false);
  const unrelated = await insert("unrelated", "completed", null, true);
  const trees = [
    [activeRoot, activeParent, active],
    [waitingRoot, waitingParent, waiting],
    [waitingChildrenRoot, waitingChildrenParent, waitingChildren],
  ].flat();
  const remaining = async () => {
    const rows = await client.unsafe<{ id: number }[]>(
      `select id::int as id from "${JOBS_SCHEMA}".jobs where plugin = $1 order by id`,
      [plugin]
    );
    return rows.map(row => row.id);
  };
  const retaining = {
    ...slowPolling,
    make: (options: Parameters<typeof slowPolling.make>[0]) =>
      makePostgresJobs({ databaseUrl, ...options, retention: "1 minute" }).pipe(Effect.orDie),
  };

  const first = await openHost(retaining);
  try {
    await eventually(async () => ((await remaining()).includes(unrelated) ? undefined : true), {
      timeout: 10_000,
      what: "the unrelated purge",
    });
    expect(await remaining()).toEqual(trees);
  } finally {
    await first.close();
  }

  await client.unsafe(
    `update "${JOBS_SCHEMA}".jobs set state = 'completed', finished_at = now()
     where id in (${active}, ${waiting}, ${waitingChildren})`
  );
  const second = await openHost(retaining);
  try {
    await eventually(async () => ((await remaining()).length === 0 ? true : undefined), {
      timeout: 10_000,
      what: "the purge after the descendants finished",
    });
    expect(await remaining()).toEqual([]);
  } finally {
    await second.close();
  }
}, 20_000);

test("a rate limit window starts when its jobs do, not when the claim waited for it", async () => {
  const host = await openHost({
    ...slowPolling,
    make: options => makePostgresJobs({ databaseUrl, ...options, pollInterval: "50 millis" }).pipe(Effect.orDie),
  });
  try {
    const plugin = await host.plugin();
    const starts: number[] = [];
    const once = defineJob({
      name: "once-a-window",
      payload: Schema.Struct({ n: Schema.Number }),
      concurrency: 2,
      rateLimit: { limit: 1, interval: "600 millis" },
      handler: () => Effect.sync(() => starts.push(performance.now())),
    });
    await plugin.run(Effect.forEach([1, 2], n => plugin.jobs.enqueue(once, { n })));
    // Another host holds the window: the first claim waits for it, inside its transaction.
    await client.unsafe(`insert into "${JOBS_SCHEMA}".rate_limits (plugin, limiter) values ($1, $2)`, [
      plugin.id,
      "once-a-window",
    ]);
    const holder = await client.reserve();
    await holder.unsafe("begin");
    await holder.unsafe(`select 1 from "${JOBS_SCHEMA}".rate_limits where plugin = $1 for update`, [plugin.id]);
    await plugin.run(plugin.jobs.work(once));
    await Bun.sleep(400);
    await holder.unsafe("commit");
    holder.release();
    await eventually(() => (starts.length === 2 ? true : undefined), { timeout: 5_000, what: "both jobs" });
    // One window apart, counted from the first start: not from the claim's transaction, 400 ms
    // earlier, which would let the second job start 200 ms after the first.
    expect((starts[1] ?? 0) - (starts[0] ?? 0)).toBeGreaterThanOrEqual(550);
  } finally {
    await host.close();
  }
});

/** A claim whose answer the proxy holds back `holdMs`, then a shutdown within `gracePeriod`. */
const lateClaim = async (holdMs: number, gracePeriod: Duration.Input, refuseRelease = false) => {
  const direct = new URL(databaseUrl);
  const sockets = new Set<Socket>();
  let claimSeen!: () => void;
  let claimReleased!: () => void;
  const claimed = new Promise<void>(resolve => (claimSeen = resolve));
  const released = new Promise<void>(resolve => (claimReleased = resolve));
  const proxy = createServer(socket => {
    sockets.add(socket);
    const upstream = connect(Number(direct.port || 5432), direct.hostname);
    sockets.add(upstream);
    let input = "";
    let detected = false;
    // Per socket pair: a second connection would otherwise hang on the first one's held answer.
    let holding = false;
    const pending: (string | Uint8Array)[] = [];
    socket.on("data", chunk => {
      input = (input + chunk.toString()).slice(-131072);
      if (!detected && input.includes("gen_random_uuid()")) {
        detected = true;
        holding = true;
        claimSeen();
        setTimeout(() => {
          holding = false;
          for (const buffered of pending) socket.write(buffered);
          pending.length = 0;
          claimReleased();
        }, holdMs);
      }
      upstream.write(chunk);
    });
    upstream.on("data", chunk => {
      if (holding) pending.push(chunk);
      else socket.write(chunk);
    });
    socket.on("error", () => upstream.destroy());
    upstream.on("error", () => socket.destroy());
    socket.on("close", () => upstream.destroy());
    upstream.on("close", () => socket.destroy());
  });
  await new Promise<void>(resolve => proxy.listen(0, "127.0.0.1", resolve));
  const address = proxy.address();
  if (address === null || typeof address === "string") throw new Error("the proxy has no TCP port");
  const proxyUrl = new URL(databaseUrl);
  proxyUrl.hostname = "127.0.0.1";
  proxyUrl.port = String(address.port);
  const host = await openHost(
    {
      ...slowPolling,
      make: options =>
        makePostgresJobs({
          databaseUrl: proxyUrl.toString(),
          ...options,
          max: 1,
          pollInterval: "50 millis",
        }).pipe(Effect.orDie),
    },
    { gracePeriod, lease: "5 seconds" }
  );
  let pluginId: string | undefined;
  try {
    const plugin = await host.plugin();
    pluginId = plugin.id;
    if (refuseRelease) {
      await client.unsafe(`drop trigger if exists refuse_late_release on "${JOBS_SCHEMA}".jobs`);
      await client.unsafe(`create or replace function "${JOBS_SCHEMA}".refuse_late_release() returns trigger language plpgsql as $$
        begin
          if old.state = 'active' and new.state = 'waiting' and new.queue = 'late-claim' then
            raise exception 'refused';
          end if;
          return new;
        end $$`);
      await client.unsafe(`create trigger refuse_late_release before update on "${JOBS_SCHEMA}".jobs
        for each row execute function "${JOBS_SCHEMA}".refuse_late_release()`);
    }
    let runs = 0;
    const job = defineJob({
      name: "late-claim",
      payload: Schema.Struct({}),
      handler: () => Effect.sync(() => runs++),
    });
    await plugin.run(plugin.jobs.enqueue(job, {}));
    await plugin.run(plugin.jobs.work(job));
    await claimed;
    await Bun.sleep(200);
    await host.close();
    await released;
    if (refuseRelease) {
      await eventually(
        () => (plugin.logs.some(entry => entry.message === "late job release failed") ? true : undefined),
        { timeout: 5_000, what: "the late release failure to be logged" }
      );
      expect(plugin.logs).toContainEqual({
        level: "error",
        message: "late job release failed",
        data: { job: "late-claim", id: expect.any(String), errorType: "JobsUnavailable" },
      });
      expect(JSON.stringify(plugin.logs)).not.toContain("refused");
      return;
    }
    const row = await eventually(
      async () => {
        const [current] = await client.unsafe<{ state: string; attempts: number; stalls: number }[]>(
          `select state, attempts, stalls from "${JOBS_SCHEMA}".jobs where plugin = $1`,
          [plugin.id]
        );
        return current?.state === "waiting" ? current : undefined;
      },
      { timeout: 5_000, what: "the late claim to be released" }
    );
    expect(row).toEqual({ state: "waiting", attempts: 0, stalls: 0 });
    expect(runs).toBe(0);
  } finally {
    await host.close().catch(() => {});
    if (refuseRelease) {
      await client.unsafe(`drop trigger if exists refuse_late_release on "${JOBS_SCHEMA}".jobs`);
      await client.unsafe(`drop function if exists "${JOBS_SCHEMA}".refuse_late_release()`);
    }
    if (pluginId !== undefined) {
      await client.unsafe(`delete from "${JOBS_SCHEMA}".jobs where plugin = $1`, [pluginId]);
    }
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => proxy.close(() => resolve()));
  }
};

test("a claim answered after shutdown gives its job back", async () => {
  // The grace period ends first: the shutdown interrupts the wait, and the answer arrives late.
  await lateClaim(1_500, "100 millis");
}, 20_000);

test("a late release failure is logged without its error text", async () => {
  await lateClaim(1_500, "100 millis", true);
}, 20_000);

test("a claim answered within the grace period is given back by the loop's handoff", async () => {
  // The answer lands before the grace ends: the handoff inside the mask releases the rows itself.
  await lateClaim(300, "3 seconds");
}, 20_000);

test("one host purges at a time: none while another holds the retention's lock", async () => {
  const plugin = testPluginId();
  await client.unsafe(
    `insert into "${JOBS_SCHEMA}".jobs (plugin, queue, state, payload, max_attempts, backoff_type, backoff_ms,
       max_backoff_ms, finished_at)
     select $1, 'old', 'completed', '{}'::jsonb, 1, 'fixed', 1, 1, now() - interval '1 hour'
     from generate_series(1, 10)`,
    [plugin]
  );
  const remaining = async () => {
    const [row] = await client.unsafe<{ left: number }[]>(
      `select count(*)::int as left from "${JOBS_SCHEMA}".jobs where plugin = $1`,
      [plugin]
    );
    return row?.left ?? -1;
  };
  const retaining = {
    ...slowPolling,
    make: (options: Parameters<typeof slowPolling.make>[0]) =>
      makePostgresJobs({ databaseUrl, ...options, retention: "1 minute" }).pipe(Effect.orDie),
  };
  // Another host is purging: it holds the lock in its transaction.
  const other = await client.reserve();
  await other.unsafe("begin");
  await other.unsafe(`select pg_advisory_xact_lock(${JOBS_RETENTION_LOCK})`);
  const waiting = await openHost(retaining);
  try {
    await Bun.sleep(1_000);
    expect(await remaining()).toBe(10);
  } finally {
    await other.unsafe("commit");
    other.release();
    await waiting.close();
  }
  // Its round over, the next host's purge goes through.
  const next = await openHost(retaining);
  try {
    await eventually(async () => ((await remaining()) === 0 ? true : undefined), {
      timeout: 10_000,
      what: "the purge",
    });
  } finally {
    await next.close();
  }
});
