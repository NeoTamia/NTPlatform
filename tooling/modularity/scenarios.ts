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

/** Packages of optional backends. No host loads them unless it chose them. */
export const OPTIONAL_BACKENDS: readonly RegExp[] = [
  /^(bullmq|ioredis|redis)$/u,
  /^@redis\//u,
  /^@neotamia\/ntplatform-[a-z0-9-]+-(redis|bullmq)$/u,
];

/** The repository's own workspace, or a temporary project that installs packed archives. */
export type Project =
  | { readonly kind: "workspace"; /** Working directory, relative to the repository. */ readonly cwd: string }
  | {
      readonly kind: "packed";
      /** Components of `dist/npm/<component>.tgz` the project depends on. */
      readonly packages: readonly string[];
      /** Its other dependencies; `catalog:` takes the root catalog's version. */
      readonly dependencies: Readonly<Record<string, string>>;
    };

export interface Scenario {
  readonly name: string;
  readonly project: Project;
  /** Script to run: relative to `cwd` for the workspace, to `consumer/` for a packed project. */
  readonly entry: string;
  readonly env?: Readonly<Record<string, string>>;
  /** Whether the process must succeed. An entry point stopped by a missing database may not. */
  readonly mustSucceed: boolean;
  /** Packages that must not be resolved, loaded or installed. */
  readonly forbidden: readonly RegExp[];
  /** Packages that must be resolved: shows the process went far enough, or that the recorder works. */
  readonly required: readonly string[];
}

/** Startup fails at the migrations, after the API resolved its imports and loaded its cache. */
const unreachableDatabase = { DATABASE_URL: "postgres://modularity:modularity@127.0.0.1:1/modularity" };

export const scenarios: readonly Scenario[] = [
  {
    name: "the API entry point on the memory cache loads no Redis code",
    project: { kind: "workspace", cwd: "apps/api" },
    entry: "src/index.ts",
    env: { ...unreachableDatabase, CACHE_BACKEND: "memory" },
    mustSucceed: false,
    forbidden: OPTIONAL_BACKENDS,
    required: ["@neotamia/ntplatform-cache-memory"],
  },
  {
    name: "control: the API entry point on Redis loads the Redis backend",
    project: { kind: "workspace", cwd: "apps/api" },
    entry: "src/index.ts",
    env: { ...unreachableDatabase, CACHE_BACKEND: "redis", REDIS_URL: "redis://127.0.0.1:1" },
    mustSucceed: false,
    forbidden: [],
    required: ["@neotamia/ntplatform-cache-redis"],
  },
  {
    name: "an npm project on the core and the memory cache installs and loads no Redis code",
    project: {
      kind: "packed",
      packages: ["sdk", "core", "cache-memory"],
      dependencies: { effect: "catalog:" },
    },
    entry: "host.ts",
    mustSucceed: true,
    forbidden: OPTIONAL_BACKENDS,
    required: ["@neotamia/ntplatform-core", "@neotamia/ntplatform-cache-memory"],
  },
];
