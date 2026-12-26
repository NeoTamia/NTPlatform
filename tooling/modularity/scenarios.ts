/**
 * What the modularity test runs. A backend a host did not choose must be neither installed nor
 * loaded: each scenario starts a host process with `record.ts` preloaded and checks the packages
 * it resolved and loaded (and, for a packed project, installed) against `forbidden`.
 *
 * To cover a new optional backend, add its packages to {@link OPTIONAL_BACKENDS} (or a pattern),
 * then add scenarios: one where the host does not choose it (it must not show up), and a control
 * where it does (it must show up in `required`, which proves the recorder sees it).
 *
 * @module
 */

/**
 * Packages of optional backends. No host loads them unless it chose them. Each optional backend
 * package of NTPlatform (`-redis`, `-bullmq`, an auth provider...) must match one of these.
 */
export const OPTIONAL_BACKENDS: readonly RegExp[] = [
  /^(bullmq|ioredis|redis)$/u,
  /^@redis\//u,
  /^@neotamia\/ntplatform-[a-z0-9-]+-(redis|bullmq)$/u,
  /^better-auth$/u,
  /^@better-auth\//u,
  /^@neotamia\/ntplatform-auth-better-auth$/u,
];

/** Valid Better Auth settings: the API reads them before it loads the backend. */
const betterAuth = {
  AUTH_BACKEND: "better-auth",
  BETTER_AUTH_SECRET: "modularity-better-auth-secret-of-32-characters",
  BETTER_AUTH_URL: "http://127.0.0.1:1",
};

/** The repository's own workspace, or a temporary project that installs packed archives. */
export type Project =
  | { readonly kind: "workspace"; /** Working directory, relative to the repository. */ readonly cwd: string }
  | {
      readonly kind: "packed";
      /**
       * The project depends on every archive of `dist/npm` but those whose package matches one of
       * these: a package of the core that declares an optional backend brings it in, and fails.
       */
      readonly except: readonly RegExp[];
      /** Its other dependencies; `catalog:` takes the root catalog's version. */
      readonly dependencies: Readonly<Record<string, string>>;
    };

export interface ScenarioContext {
  /** `TEST_DATABASE_URL`, checked to name a test database. Throws when it is not set. */
  readonly testDatabaseUrl: () => string;
  /** A TCP port free when the scenario starts. */
  readonly port: number;
}

export interface Scenario {
  readonly name: string;
  readonly project: Project;
  /** Script to run: relative to `cwd` for the workspace, to `consumer/` for a packed project. */
  readonly entry: string;
  /** Runs first, in the scenario's working directory: the API's build, for its bundle. */
  readonly prepare?: readonly string[];
  /** Its environment, on top of `PATH`, `HOME` and `NODE_ENV=test`. */
  readonly env?: (context: ScenarioContext) => Readonly<Record<string, string>>;
  /**
   * Output that says the host is up: the process gets SIGTERM once it prints it, and must have
   * printed it. Without it, the process runs until it exits by itself.
   */
  readonly readyWhen?: string;
  /** Whether the process must exit with 0 (after SIGTERM, with `readyWhen`). */
  readonly mustSucceed: boolean;
  /** Packages that must not be resolved, loaded or installed. */
  readonly forbidden: readonly RegExp[];
  /** Packages that must be resolved: shows the process went far enough, or that the recorder works. */
  readonly required: readonly string[];
}

/** Redis drivers: BullMQ itself must not bring one, it runs on Bun's built-in client. */
const REDIS_DRIVERS: readonly RegExp[] = [/^(ioredis|redis)$/u, /^@redis\//u];

/** The API on the test database, serving the example plugin, until it logs that it listens. */
const api = (context: ScenarioContext) => ({
  DATABASE_URL: context.testDatabaseUrl(),
  API_HOST: "127.0.0.1",
  API_PORT: String(context.port),
  PLUGINS_DIR: "../../plugins",
  PLUGINS_ALLOW_IDS: "example",
  PLUGINS_WATCH: "false",
});

export const scenarios: readonly Scenario[] = [
  {
    name: "the API on the memory cache and the admin token serves without loading Redis or Better Auth code",
    project: { kind: "workspace", cwd: "apps/api" },
    entry: "src/index.ts",
    env: context => ({ ...api(context), CACHE_BACKEND: "memory", JOBS_BACKEND: "postgres", AUTH_BACKEND: "token" }),
    readyWhen: '"event":"server.started"',
    mustSucceed: true,
    forbidden: OPTIONAL_BACKENDS,
    // The example plugin loads inside `createHost`, after the migrations: the whole startup ran.
    required: [
      "@neotamia/ntplatform-cache-memory",
      "@neotamia/ntplatform-jobs-postgres",
      "@neotamia/ntplatform-plugin-example",
    ],
  },
  {
    name: "the API bundle on the memory cache and the admin token serves without loading Redis or Better Auth code",
    project: { kind: "workspace", cwd: "apps/api" },
    prepare: ["bun", "run", "build"],
    entry: "dist/index.js",
    // The bundle reads NODE_ENV as `production`: the proxies must be named (none here).
    env: context => ({
      ...api(context),
      CACHE_BACKEND: "memory",
      JOBS_BACKEND: "postgres",
      AUTH_BACKEND: "token",
      AUTH_TRUSTED_PROXIES: "none",
    }),
    readyWhen: '"event":"server.started"',
    mustSucceed: true,
    forbidden: OPTIONAL_BACKENDS,
    // The bundle leaves the jobs backends out: it resolves the chosen one from node_modules.
    required: ["@neotamia/ntplatform-jobs-postgres", "@neotamia/ntplatform-plugin-example"],
  },
  {
    name: "control: the API entry point on Redis loads the Redis backend",
    project: { kind: "workspace", cwd: "apps/api" },
    entry: "src/index.ts",
    // Nothing listens on these ports: the startup fails once the backend module is loaded.
    env: () => ({
      DATABASE_URL: "postgres://modularity:modularity@127.0.0.1:1/modularity_test",
      CACHE_BACKEND: "redis",
      REDIS_URL: "redis://127.0.0.1:1",
    }),
    mustSucceed: false,
    forbidden: [],
    required: ["@neotamia/ntplatform-cache-redis"],
  },
  {
    name: "the API without jobs serves without loading a jobs backend",
    project: { kind: "workspace", cwd: "apps/api" },
    entry: "src/index.ts",
    env: context => ({ ...api(context), CACHE_BACKEND: "memory", JOBS_BACKEND: "none" }),
    readyWhen: '"event":"server.started"',
    mustSucceed: true,
    forbidden: [...OPTIONAL_BACKENDS, /^@neotamia\/ntplatform-jobs-/u],
    required: ["@neotamia/ntplatform-plugin-example"],
  },
  {
    name: "control: the API on BullMQ loads the BullMQ backend, and no Redis driver",
    project: { kind: "workspace", cwd: "apps/api" },
    entry: "src/index.ts",
    // Nothing listens on this Redis port: the startup goes on past the import, then fails.
    env: context => ({ ...api(context), JOBS_BACKEND: "bullmq", REDIS_URL: "redis://127.0.0.1:1" }),
    mustSucceed: false,
    forbidden: REDIS_DRIVERS,
    required: ["@neotamia/ntplatform-jobs-bullmq", "bullmq"],
  },
  {
    name: "control: the API entry point on Better Auth loads the Better Auth backend",
    project: { kind: "workspace", cwd: "apps/api" },
    entry: "src/index.ts",
    // Nothing listens on this port: the startup fails once the backend module is loaded.
    env: () => ({ DATABASE_URL: "postgres://modularity:modularity@127.0.0.1:1/modularity_test", ...betterAuth }),
    mustSucceed: false,
    forbidden: [],
    required: ["@neotamia/ntplatform-auth-better-auth", "better-auth"],
  },
  {
    name: "an npm project on every package but the optional backends installs and loads none of them",
    project: { kind: "packed", except: OPTIONAL_BACKENDS, dependencies: { effect: "catalog:" } },
    entry: "host.ts",
    mustSucceed: true,
    forbidden: OPTIONAL_BACKENDS,
    required: ["@neotamia/ntplatform-core", "@neotamia/ntplatform-cache-memory"],
  },
  {
    name: "an npm project on the PostgreSQL jobs backend installs and loads no BullMQ",
    project: { kind: "packed", except: OPTIONAL_BACKENDS, dependencies: { effect: "catalog:" } },
    entry: "jobs-postgres-host.ts",
    // No query runs: the database is never reached.
    env: () => ({ DATABASE_URL: "postgres://modularity:modularity@127.0.0.1:1/modularity_test" }),
    mustSucceed: true,
    forbidden: OPTIONAL_BACKENDS,
    required: ["@neotamia/ntplatform-jobs-postgres"],
  },
  {
    name: "control: an npm project on the BullMQ jobs backend installs BullMQ, and no Redis driver",
    project: {
      kind: "packed",
      except: [/^@neotamia\/ntplatform-cache-redis$/u],
      dependencies: { effect: "catalog:" },
    },
    entry: "jobs-bullmq-host.ts",
    mustSucceed: true,
    forbidden: REDIS_DRIVERS,
    required: ["@neotamia/ntplatform-jobs-bullmq", "bullmq"],
  },
  {
    name: "an npm project on the admin token serves the platform API without installing or loading Better Auth",
    project: {
      kind: "packed",
      except: OPTIONAL_BACKENDS,
      dependencies: { effect: "catalog:", elysia: "catalog:", "@casl/ability": "catalog:" },
    },
    entry: "token-host.ts",
    mustSucceed: true,
    forbidden: OPTIONAL_BACKENDS,
    required: ["@neotamia/ntplatform-http", "@neotamia/ntplatform-core"],
  },
];
