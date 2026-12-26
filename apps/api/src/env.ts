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

/** How callers may authenticate with this configuration, for the start-up log: `session,token`. */
export function authMethods(env: Pick<ApiEnv, "auth" | "adminToken">): string {
  const methods = [...(env.auth.backend === "better-auth" ? ["session"] : []), ...(env.adminToken ? ["token"] : [])];
  return methods.length ? methods.join(",") : "none";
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
  };
}
