import { isIP } from "node:net";
import { resolve } from "node:path";
import { isPluginId } from "@neotamia/ntplatform-sdk";

/** Where the API discovers plugin packages, and which ones it trusts. */
export interface PluginsEnv {
  /** Absolute path of the plugins directory; without one, no package is discovered. */
  directory: string | undefined;
  /** Plugin ids and absolute paths the host loads; anything else is refused. */
  allow: { ids: string[]; paths: string[] };
  /** Whether packages are installed, upgraded and uninstalled as the directory changes. */
  watch: boolean;
  /** Seconds between two retries of the plugins whose failure may pass (`locked`, `pending`...). */
  retrySeconds: number;
}

/** The cache backend behind the plugins' `Cache` service. */
export type CacheEnv =
  | {
      backend: "memory";
      /** Most entries held, across every plugin; each one holds half at most. */
      maxEntries: number;
      /** Most bytes held, across every plugin; each one holds half at most. */
      maxBytes: number;
    }
  | {
      backend: "redis";
      url: string;
      /** First segment of every key: one per host or environment sharing the Redis. */
      keyPrefix: string;
    };
/** Backend of the jobs port, as `JOBS_BACKEND` names it. */
export type JobsEnv =
  /** No `Jobs` service: a plugin that requires it waits. */
  | { readonly backend: "none" }
  /** On `DATABASE_URL`, in the `ntplatform_jobs` schema. */
  | { readonly backend: "postgres" }
  /** On BullMQ: `REDIS_URL`, the keys under `JOBS_REDIS_PREFIX`. */
  | { readonly backend: "bullmq"; readonly redisUrl: string; readonly prefix: string };

/**
 * Who may call the API. `token`: the bearer of `ADMIN_TOKEN` may do anything, nobody else anything.
 * `better-auth`: accounts, cookie sessions and roles (`@neotamia/ntplatform-auth-better-auth`),
 * loaded only when chosen.
 */
export type AuthEnv =
  | { backend: "token" }
  | {
      backend: "better-auth";
      /** Signs the cookies: at least 32 characters, the same on every instance. */
      secret: string;
      /** Public origin of the API, as browsers reach it. */
      url: string;
      /** Whether anyone may create an account. */
      allowSignUp: boolean;
      /** `none` (clients reach the API directly) or the reverse proxies' addresses and ranges. */
      trustedProxies: "none" | string[];
      /** Header the trusted proxies set. */
      clientAddressHeader: string;
      /** Whether sign-ins and Better Auth's other routes are rate limited per client address. */
      rateLimit: boolean;
    };

export interface ApiEnv {
  host: string;
  port: number;
  corsOrigins: (string | RegExp)[];
  databaseUrl: string;
  /** Bearer token that grants every permission, with either backend (machine clients). Without it and without accounts, the admin API denies every request. */
  adminToken: string | undefined;
  auth: AuthEnv;
  plugins: PluginsEnv;
  cache: CacheEnv;
  jobs: JobsEnv;
}

// A leading `*.` allows any subdomain depth, for example worktree-isolated
// Nook routes such as https://web.<worktree>.<project>.localhost.
function parseCorsOrigin(entry: string): string | RegExp | undefined {
  const wildcard = /^(https?:\/\/)\*\.(.+)$/.exec(entry);
  const origin = wildcard ? `${wildcard[1]}${wildcard[2]}` : entry;
  const url = URL.parse(origin);
  if (!url || !["http:", "https:"].includes(url.protocol) || url.origin !== origin) return undefined;
  if (!wildcard) return origin;
  const host = url.host.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${url.protocol}//(?:[a-z0-9-]+\\.)+${host}$`);
}

async function readSecret(name: string): Promise<string | undefined> {
  const direct = process.env[name];
  if (direct) return direct;
  const file = process.env[`${name}_FILE`];
  if (!file) return undefined;
  return (await Bun.file(file).text()).trim();
}

/** A comma-separated list, or undefined when the variable is not set at all. */
function list(name: string): string[] | undefined {
  const value = process.env[name];
  if (value === undefined) return undefined;
  return value
    .split(",")
    .map(entry => entry.trim())
    .filter(Boolean);
}

function flag(name: string, fallback: boolean): boolean {
  const value = process.env[name]?.trim().toLowerCase();
  if (value === undefined || value === "") return fallback;
  if (["true", "1", "yes"].includes(value)) return true;
  if (["false", "0", "no"].includes(value)) return false;
  throw new Error(`${name} must be true or false`);
}

/** Hosts on which a plain `http:` API is only reachable from the machine itself. */
const isLocalHost = (hostname: string) =>
  ["localhost", "127.0.0.1", "[::1]"].includes(hostname) || hostname.endsWith(".localhost");

/**
 * Fixed warning events the API logs at start for this configuration: in production, Better Auth
 * without its rate limit lets anyone try passwords as fast as the API answers.
 */
export function authWarnings(env: Pick<ApiEnv, "auth">, nodeEnv = process.env.NODE_ENV): string[] {
  return env.auth.backend === "better-auth" && !env.auth.rateLimit && nodeEnv === "production"
    ? ["auth.rate_limit.disabled"]
    : [];
}

/** How callers may authenticate with this configuration, for the start-up log: `session,token`. */
export function authMethods(env: Pick<ApiEnv, "auth" | "adminToken">): string {
  const methods = [...(env.auth.backend === "better-auth" ? ["session"] : []), ...(env.adminToken ? ["token"] : [])];
  return methods.length ? methods.join(",") : "none";
}

/** An IP address, or a CIDR range (`10.0.0.0/8`, `2001:db8::/32`). */
function isAddressOrRange(entry: string): boolean {
  const [address = "", prefix, ...rest] = entry.split("/");
  const family = isIP(address);
  if (family === 0 || rest.length > 0) return false;
  if (prefix === undefined) return true;
  const bits = Number(prefix);
  return /^\d{1,3}$/.test(prefix) && bits <= (family === 6 ? 128 : 32);
}

async function loadAuthEnv(): Promise<AuthEnv> {
  const backend = process.env.AUTH_BACKEND?.trim() || "token";
  if (backend === "token") return { backend };
  if (backend !== "better-auth") throw new Error("AUTH_BACKEND must be token or better-auth");
  const secret = await readSecret("BETTER_AUTH_SECRET");
  if (!secret || secret.length < 32) {
    throw new Error("BETTER_AUTH_SECRET (or BETTER_AUTH_SECRET_FILE) of at least 32 characters is required");
  }
  const url = process.env.BETTER_AUTH_URL?.trim() ?? "";
  const parsed = URL.parse(url);
  // Compared on the parsed URL: nothing after the origin but an optional `/`.
  const bare =
    parsed?.pathname === "/" &&
    !parsed.search &&
    !parsed.hash &&
    !parsed.username &&
    !parsed.password &&
    !url.endsWith("#") &&
    !url.endsWith("?");
  if (!parsed || !["http:", "https:"].includes(parsed.protocol) || !bare) {
    throw new Error("BETTER_AUTH_URL must be the API's public origin, without a path");
  }
  // Cookies of a session over plain HTTP are readable on the way: only on the machine itself.
  if (parsed.protocol === "http:" && !isLocalHost(parsed.hostname)) {
    throw new Error("BETTER_AUTH_URL must use https outside localhost");
  }
  // The rate limiter counts per client address: behind a proxy it must know which hops to trust,
  // or every client would share the proxy's counter. Production says so explicitly.
  const production = process.env.NODE_ENV === "production";
  const proxies = process.env.AUTH_TRUSTED_PROXIES?.trim();
  if (!proxies && production) {
    throw new Error(
      "AUTH_TRUSTED_PROXIES is required in production: `none` when clients reach the API directly, else the proxies' addresses"
    );
  }
  const trustedProxies =
    !proxies || proxies === "none"
      ? ("none" as const)
      : proxies
          .split(",")
          .map(entry => entry.trim())
          .filter(Boolean);
  // Checked here, before the migrations, rather than when the backend starts.
  const invalidProxy = trustedProxies === "none" ? undefined : trustedProxies.find(entry => !isAddressOrRange(entry));
  if (invalidProxy !== undefined) {
    throw new Error(
      `AUTH_TRUSTED_PROXIES contains an entry that is neither an IP address nor a CIDR range: ${invalidProxy}`
    );
  }
  const clientAddressHeader = process.env.AUTH_CLIENT_IP_HEADER?.trim().toLowerCase() || "x-forwarded-for";
  if (!/^[a-z0-9-]+$/.test(clientAddressHeader)) throw new Error("AUTH_CLIENT_IP_HEADER must be a header name");
  return {
    backend,
    secret,
    url: parsed.origin,
    allowSignUp: flag("AUTH_SIGN_UP", false),
    trustedProxies,
    clientAddressHeader,
    rateLimit: flag("AUTH_RATE_LIMIT", production),
  };
}

/**
 * Plugins are denied by default, as the loader does. When NODE_ENV is `development` or `test`, a
 * plugins directory with no allowlist set trusts that directory, and it is watched: the
 * development defaults. Any other NODE_ENV, or none, gets the production ones.
 */
function loadPluginsEnv(): PluginsEnv {
  // Only an explicit development or test environment: a host with no NODE_ENV is not one.
  const development = process.env.NODE_ENV === "development" || process.env.NODE_ENV === "test";
  const configured = process.env.PLUGINS_DIR?.trim();
  // Relative to the working directory: apps/api under `bun run dev`.
  const directory = configured ? resolve(configured) : undefined;
  const ids = list("PLUGINS_ALLOW_IDS");
  const paths = list("PLUGINS_ALLOW_PATHS")?.map(path => resolve(path));
  const invalid = ids?.find(id => !isPluginId(id));
  if (invalid !== undefined) throw new Error(`PLUGINS_ALLOW_IDS contains an invalid plugin id: ${invalid}`);
  const trustDirectory = development && ids === undefined && paths === undefined && directory !== undefined;
  const retrySeconds = Number(process.env.PLUGINS_RETRY_SECONDS?.trim() || "30");
  if (!Number.isFinite(retrySeconds) || retrySeconds < 1) throw new Error("PLUGINS_RETRY_SECONDS must be at least 1");
  return {
    directory,
    allow: { ids: ids ?? [], paths: trustDirectory ? [directory] : (paths ?? []) },
    watch: flag("PLUGINS_WATCH", development),
    retrySeconds,
  };
}

const REDIS_PROTOCOLS = new Set([
  "redis:",
  "rediss:",
  "redis+tls:",
  "redis+unix:",
  "redis+tls+unix:",
  "valkey:",
  "valkeys:",
]);

/** Smallest `CACHE_MAX_BYTES`: 4 MiB, so that each plugin's half holds the largest entry. */
export const MIN_CACHE_MAX_BYTES = 4 * 1024 * 1024;

/** `CACHE_BACKEND` (`memory` by default, or `redis` with `REDIS_URL`) and its settings. */
export async function loadCacheEnv(): Promise<CacheEnv> {
  const backend = process.env.CACHE_BACKEND?.trim() || "memory";
  if (backend === "memory") {
    const maxEntries = Number(process.env.CACHE_MAX_ENTRIES?.trim() || "10000");
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new Error("CACHE_MAX_ENTRIES must be a positive integer");
    }
    const maxBytes = Number(process.env.CACHE_MAX_BYTES?.trim() || String(64 * 1024 * 1024));
    // Each plugin holds half: that half must fit the largest entry, a value of
    // MAX_CACHE_VALUE_BYTES (1 MiB) with its key and tags, so 1 MiB a plugin is not enough.
    if (!Number.isSafeInteger(maxBytes) || maxBytes < MIN_CACHE_MAX_BYTES) {
      throw new Error(`CACHE_MAX_BYTES must be an integer of at least ${MIN_CACHE_MAX_BYTES} (4 MiB)`);
    }
    return { backend, maxEntries, maxBytes };
  }
  if (backend !== "redis") throw new Error("CACHE_BACKEND must be memory or redis");
  const url = await readSecret("REDIS_URL");
  if (!url) throw new Error("REDIS_URL or REDIS_URL_FILE is required when CACHE_BACKEND is redis");
  if (!REDIS_PROTOCOLS.has(URL.parse(url)?.protocol ?? "")) {
    throw new Error("REDIS_URL must be a redis://, rediss:// or valkey:// URL");
  }
  // Checked by `loadCacheStore` against the backend's own pattern: importing it here would load
  // the Redis backend in every host.
  const keyPrefix = process.env.CACHE_KEY_PREFIX?.trim() || "ntplatform";
  return { backend, url, keyPrefix };
}

/**
 * `postgres` by default: the API needs PostgreSQL anyway, so plugins get their jobs without another
 * service, and nothing of BullMQ is loaded. `bullmq` needs `REDIS_URL` (or `REDIS_URL_FILE`).
 */
async function loadJobsEnv(): Promise<JobsEnv> {
  const backend = process.env.JOBS_BACKEND?.trim() || "postgres";
  if (backend === "none" || backend === "postgres") return { backend };
  if (backend !== "bullmq") throw new Error("JOBS_BACKEND must be none, postgres or bullmq");
  const redisUrl = await readSecret("REDIS_URL");
  if (!redisUrl) throw new Error("JOBS_BACKEND=bullmq requires REDIS_URL or REDIS_URL_FILE");
  // The same URLs as the cache's: Bun's Redis client, which the BullMQ backend runs on, reads them.
  if (!REDIS_PROTOCOLS.has(URL.parse(redisUrl)?.protocol ?? "")) {
    throw new Error("REDIS_URL must be a redis://, rediss:// or valkey:// URL");
  }
  const prefix = process.env.JOBS_REDIS_PREFIX?.trim() || "ntplatform";
  // BullMQ separates its keys with `:`, and a queue name may hold none.
  if (!/^[A-Za-z0-9_.-]+$/u.test(prefix)) throw new Error("JOBS_REDIS_PREFIX may only hold letters, digits, _ . and -");
  return { backend, redisUrl, prefix };
}

export async function loadApiEnv(): Promise<ApiEnv> {
  const databaseUrl = await readSecret("DATABASE_URL");
  if (!databaseUrl) throw new Error("DATABASE_URL or DATABASE_URL_FILE is required");
  // Under Nook (NOOK_URL is set), HOST and PORT are the allocated route and win over .env.
  const nook = process.env.NOOK_URL ? process.env : {};
  const port = Number(nook.PORT ?? process.env.API_PORT ?? "8080");
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("API_PORT is invalid");
  const parsedDatabaseUrl = URL.parse(databaseUrl);
  if (
    !parsedDatabaseUrl ||
    !["postgres:", "postgresql:"].includes(parsedDatabaseUrl.protocol) ||
    !parsedDatabaseUrl.hostname ||
    parsedDatabaseUrl.pathname.length < 2
  ) {
    throw new Error("DATABASE_URL must be a PostgreSQL URL with a database name");
  }
  const corsEntries = (process.env.CORS_ORIGINS ?? "http://localhost:3000")
    .split(",")
    .map(origin => origin.trim())
    .filter(Boolean);
  const corsOrigins = corsEntries.flatMap(entry => parseCorsOrigin(entry) ?? []);
  if (!corsEntries.length || corsOrigins.length !== corsEntries.length)
    throw new Error("CORS_ORIGINS must contain HTTP origins without paths");
  const adminToken = await readSecret("ADMIN_TOKEN");
  if (adminToken !== undefined && adminToken.length < 16) throw new Error("ADMIN_TOKEN must be at least 16 characters");
  return {
    host: nook.HOST ?? process.env.API_HOST ?? "0.0.0.0",
    port,
    corsOrigins,
    databaseUrl,
    adminToken,
    auth: await loadAuthEnv(),
    plugins: loadPluginsEnv(),
    cache: await loadCacheEnv(),
    jobs: await loadJobsEnv(),
  };
}
