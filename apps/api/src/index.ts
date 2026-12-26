import { createDatabase, makePluginDatabase, pluginMigratorLayer, runMigrations } from "@neotamia/ntplatform-database";
import { errorType } from "@neotamia/ntplatform-core";
import { log } from "@neotamia/ntplatform-http";
import { sql } from "drizzle-orm";
import { Duration } from "effect";
import { CacheBackendNotInstalled, loadCacheStore } from "./cache";
import { authMethods, loadApiEnv } from "./env";
import { createHost, type Host, type HostAuth } from "./host";
import { JobsBackendNotInstalled, loadJobsBackend } from "./jobs";

const env = await loadApiEnv();
// Imported only when chosen, before anything else can fail: a host with the admin token never
// loads Better Auth, and one that chose it finds out at once if the package is missing.
const betterAuth = env.auth.backend === "better-auth" ? await import("./auth/better-auth") : undefined;
if (env.auth.backend === "token" && !env.adminToken) log("warn", "admin.disabled");
if (!env.plugins.directory) log("warn", "plugins.directory.unset");
const { client, db } = createDatabase(env.databaseUrl);
let host: Host | undefined;
/** Closes what the authentication backend opened, once the host stopped. */
let closeAuth = async (): Promise<void> => {};

try {
  // Before the migrations: a backend package that does not load fails the startup at once.
  const cache = await loadCacheStore(env.cache, { warn: event => log("warn", event) });
  log("info", "migrations.started");
  await runMigrations(env.databaseUrl);
  log("info", "migrations.completed");
  const jobs = await loadJobsBackend(env.jobs, env.databaseUrl);
  log("info", "jobs.backend", { backend: env.jobs.backend });
  let auth: HostAuth | undefined;
  if (betterAuth && env.auth.backend === "better-auth") {
    const backend = await betterAuth.openBetterAuth(env, env.auth, log);
    closeAuth = () => backend.close();
    auth = betterAuth.hostAuthOf(backend, log, env.adminToken);
  }
  log("info", "auth.backend", { backend: env.auth.backend, methods: authMethods(env) });
  host = await createHost({
    corsOrigins: env.corsOrigins,
    adminToken: env.adminToken,
    ...(auth ? { auth } : {}),
    discovery: {
      ...(env.plugins.directory === undefined ? {} : { directory: env.plugins.directory }),
      allow: env.plugins.allow,
      watch: env.plugins.watch,
    },
    migrator: pluginMigratorLayer(env.databaseUrl),
    database: makePluginDatabase(env.databaseUrl),
    cache,
    ...(jobs === undefined ? {} : { jobs }),
    retryInterval: Duration.seconds(env.plugins.retrySeconds),
    isReady: async () => {
      try {
        await db.execute(sql`select 1`);
        return true;
      } catch {
        return false;
      }
    },
  });
  // Elysia 2 compiles routes asynchronously and calls back only once the server is listening.
  host.app.listen({ hostname: env.host, port: env.port, idleTimeout: host.idleTimeout }, () =>
    log("info", "server.started", { host: env.host, port: env.port })
  );
} catch (error) {
  // Fixed events an operator can search for: the image lacks the package of CACHE_BACKEND, or of
  // JOBS_BACKEND.
  if (error instanceof CacheBackendNotInstalled) log("error", "cache.backend.not_installed");
  if (error instanceof JobsBackendNotInstalled) log("error", "jobs.backend.not_installed");
  log("error", "startup.failed", { errorType: errorType(error) });
  await host?.runtime.dispose();
  await closeAuth();
  await client.end();
  process.exit(1);
}

/**
 * Last resort only, under `stop_grace_period` (30 seconds): `host.stop` ends within its shutdown
 * budget (15 seconds, plus a second for the listener), and closing the pool within 5 seconds.
 */
const SHUTDOWN_DEADLINE_MS = 25_000;

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  const deadline = setTimeout(() => {
    log("error", "shutdown.deadline");
    process.exit(1);
  }, SHUTDOWN_DEADLINE_MS);
  deadline.unref();
  try {
    await host?.stop();
    await closeAuth();
    await client.end({ timeout: 5 });
    log("info", "server.stopped");
  } catch {
    log("error", "shutdown.failed");
    process.exitCode = 1;
  } finally {
    clearTimeout(deadline);
  }
  // `bun --watch` keeps the process alive after its event loop drains.
  process.exit();
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
