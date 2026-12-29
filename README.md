<!-- Improved compatibility of back to top link: See: https://github.com/othneildrew/Best-README-Template/pull/73 -->

<a name="readme-top"></a>
<!--
*** Thanks for checking out the Best-README-Template. If you have a suggestion
*** that would make this better, please fork the repo and create a pull request
*** or simply open an issue with the tag "enhancement".
*** Don't forget to give the project a star!
*** Thanks again! Now go create something AMAZING! :D
-->

<!-- PROJECT SHIELDS -->
<!--
*** Reference-style links are used for readability. Their definitions are at
*** the bottom of this document.
-->

<!-- PROJECT LOGO -->
<br />
<div align="center">
  <a href="https://github.com/NeoTamia/NTPlatform">
    <img src="https://avatars.githubusercontent.com/u/210235009?s=200&v=4" alt="Logo" width="80" height="80">
  </a>

<h3 align="center">ntplatform</h3>

  <p align="center">
    A modular Bun runtime, Elysia API and Nuxt dashboard for plugin-based applications. <br />
    <br />
    <a href="https://github.com/NeoTamia/NTPlatform/issues">Report Bug</a>
    ·
    <a href="https://github.com/NeoTamia/NTPlatform/issues">Request Feature</a>
  </p>
</div>

<!-- TABLE OF CONTENTS -->
<details>
  <summary>Table of Contents</summary>
  <ol>
    <li>
      <a href="#about-the-project">About The Project</a>
      <ul>
        <li><a href="#uses">Uses</a></li>
        <li><a href="#architecture">Architecture</a></li>
      </ul>
    </li>
    <li>
      <a href="#getting-started">Getting Started</a>
      <ul>
        <li><a href="#prerequisites">Prerequisites</a></li>
        <li><a href="#use-the-npm-packages">Use the npm packages</a></li>
        <li><a href="#installation">Installation</a></li>
      </ul>
    </li>
    <li>
      <a href="#usage">Usage</a>
      <ul>
        <li><a href="#running">Running</a></li>
        <li><a href="#validation">Validation</a></li>
      </ul>
    </li>
    <li><a href="#build">Build</a></li>
    <li><a href="#containers-and-releases">Containers and releases</a></li>
    <li><a href="#contributing">Contributing</a></li>
    <li><a href="#security">Security</a></li>
    <li><a href="#license">License</a></li>
    <li><a href="#authors">Authors</a></li>
  </ol>
</details>

<!-- ABOUT THE PROJECT -->

## About The Project

NTPlatform provides reusable TypeScript packages for Bun applications. Each application owns
its API, dashboard, plugins and deployment. The apps in this repository demonstrate how to
compose the packages.

`apps/api` is a playground host: it discovers the plugin packages of `PLUGINS_DIR` (the
repository's `plugins/` directory in development, where the example plugin lives) and serves the
admin API. Set `ADMIN_TOKEN` in `.env` and send it as `Authorization: Bearer <token>` to list,
enable, disable and reload plugins under `/api/v1/plugins`, or switch to accounts and roles with
`AUTH_BACKEND=better-auth` (see [Authentication](#authentication)). Plugins serve their own API under
`/api/plugins/<id>/v<N>/...`. The admin API answers synchronously, so the listener's idle timeout
is Bun's maximum, 255 seconds (`IDLE_TIMEOUT_SECONDS` in `apps/api/src/host.ts`).

#### Plugins of the API

A plugin package declares itself in its `package.json` (`"ntplatform": { "id": "example",
"plugin": "./src/plugin.ts" }`) and is loaded at runtime by the core's plugin loader, never
bundled into the API. The API reads:

| Variable                | Default                                 | Meaning                                                                                                                                            |
| ----------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PLUGINS_DIR`           | none: nothing is discovered             | Directory whose sub-directories (and `@scope/*`) are plugin packages, relative to the API's working directory                                      |
| `PLUGINS_ALLOW_IDS`     | none                                    | Comma-separated plugin ids the API trusts                                                                                                          |
| `PLUGINS_ALLOW_PATHS`   | `PLUGINS_DIR` in development, else none | Comma-separated directories whose packages the API trusts (compared as real paths)                                                                 |
| `PLUGINS_WATCH`         | `true` in development, else `false`     | Install, upgrade and uninstall packages as `PLUGINS_DIR` changes                                                                                   |
| `PLUGINS_RETRY_SECONDS` | `30` (at least `1`)                     | First wait before retrying a plugin whose failure may pass (`locked`, `pending`, `interrupted`); doubled after each failed retry, up to 10 minutes |

Plugins are denied by default, as the loader does. "In development" means `NODE_ENV` is
`development` or `test`; without `NODE_ENV`, the API takes the production defaults. Setting either
allowlist variable, even empty, replaces the development default. A package that is not allowed, or
does not load, is logged and the others go on; `GET /api/v1/plugin-load-failures` lists such
packages (relative to `PLUGINS_DIR`, with the error and a message, never the raw error), and the
dashboard's Plugins page shows them. Packages of `PLUGINS_DIR` resolve their dependencies
from their own `node_modules`: `plugins/*` is a workspace, so `bun install` installs them. Under
`bun run dev`, `bun --watch` restarts the API when a file it loaded changes, plugin files included;
the loader's watch therefore shows when a package is added or removed, and on a host run without
`--watch`. With `PLUGINS_WATCH`, a package that failed to load is also retried when its
`package.json` is touched; an installed one is reloaded only when a file it loaded changes contents
(touching its `package.json` does not reload it). After a change of code the loader does not watch
(outside the package, in its `node_modules`), `POST /api/v1/plugins/<id>/reload` loads the code of
an installed plugin again, watched or not (`501` on a host without a loader, `409` with the host's
reason when the new code does not load or start). `POST /api/v1/plugins/<id>/enable` only starts
the code already loaded again: enough after a fix of a data file the plugin reads, or once a cause
outside the host passed. The API runs the plugins' migrations and gives them the `PluginDatabase`
service, both on `DATABASE_URL`. `NTPLATFORM_PLUGINS_DIR` is another setting: where the web build
looks for dashboard layers. See [Docker deployment](deploy/README.md#plugins) for the image.

The host never logs nor serves the text of what a plugin's code throws (its message, its stack, its
class name unless the language or the runtime defines it): it may carry a path, a secret or user
data. A failed plugin's status in `GET /api/v1/plugins` carries a `reason`, a message the host
writes itself (marked `hostMessage: true`), and `errorType`: the `_tag` of a tagged error, the class
of a standard one, `Error` for any other error and `UnknownError` for a value that is not one. A
tag is shown as is, so give it a static name: one longer than 48 characters, or with a run of 8
digits or 12 capitals, shows as `Error`. A failed migration's message names the SQLSTATE of the
database's answer (`migrations failed (42704)`), never the answer itself. A plugin that wants to
explain why it failed logs it itself, with the `log` of its `Plugin` service and scalar fields it
chose to share, before failing; the default logger writes an `Error` among the fields as its type:

```ts
export default definePlugin({
  id: "notes",
  name: "Notes",
  enable: Effect.gen(function* () {
    const { log } = yield* Plugin;
    const store = yield* connect(config).pipe(
      // Fields the plugin chose to share: never the error itself.
      Effect.tapError(() => Effect.sync(() => log.error("notes store unreachable", { host: config.host }))),
      Effect.mapError(() => new StoreUnreachable())
    );
    // ...
  }),
});
```

The host logs `plugin fiber failed` with the plugin id and `errorType` when a fiber forked in the
plugin's Effect context fails or dies. This includes `forkScoped`, `forkIn` and `forkDetach`.
Success, interruption alone and root fibers started with a captured context stay silent. The
event leaves the plugin's state unchanged and does not restart the task. Prefer `forkScoped`
for background work that should stop when the plugin is disabled.

The host sees each fork's exit before its caller can handle the failure. Concurrent operations
such as `Effect.all` and `Effect.forEach` can fork internally. A failure that propagates through
nested forks can produce one log per failed fiber, even if a caller recovers later. To keep an
expected failure silent, handle it inside the fork or wrap each concurrent item in `Effect.exit`.

A plugin's response stream that fails (an SSE whose upstream broke) cuts the client's connection,
as any failed stream does; the host logs `plugin stream failed` with the request id and `errorType`
under the plugin's logger, and the runtime writes nothing of its own.

#### Cache of the API

Plugins that list `Cache` (from `@neotamia/ntplatform-sdk/cache`) in `requires` get a cache of
their own: every key, prefix and tag lives in the plugin's namespace, so a plugin cannot read,
overwrite or invalidate another plugin's entries. Values go through an Effect `Schema`, encoded to
JSON on `set` and decoded on `get`; a value that no longer decodes (written by an older version)
is a miss. On a shared Redis during a rolling deploy, both versions run at once and would keep
overwriting each other's values: when a value's schema changes incompatibly, change its keys too
(`user:v2:42`). Failures are typed: `CacheUnavailable` when the backend does not answer,
`InvalidCacheArgument`, `CacheValueInvalid`.

```ts
Effect.gen(function* () {
  const cache = yield* Cache;
  yield* cache.set("user:42", User, user, { ttl: "5 minutes", tags: ["users"] });
  const cached = yield* cache.get("user:42", User); // Option<User>
  yield* cache.invalidateTag("users"); // or cache.invalidatePrefix("user:"), cache.delete("user:42")
});
```

The SDK holds only the port (`Cache`, `CacheStore`). Each backend is its own package, with its own
dependencies, and the API imports the one `CACHE_BACKEND` names when it starts, never the other:

| Variable                       | Default      | Meaning                                                                                               |
| ------------------------------ | ------------ | ----------------------------------------------------------------------------------------------------- |
| `CACHE_BACKEND`                | `memory`     | `memory` (`@neotamia/ntplatform-cache-memory`) or `redis` (`@neotamia/ntplatform-cache-redis`)        |
| `CACHE_MAX_ENTRIES`            | `10000`      | `memory`: most entries held, across every plugin; each plugin holds half at most                      |
| `CACHE_MAX_BYTES`              | `67108864`   | `memory`: most bytes of keys, values and tags (64 MiB, at least 4 MiB), with the same half per plugin |
| `REDIS_URL` / `REDIS_URL_FILE` | none         | `redis`: required, a `redis://`, `rediss://` or `valkey://` URL with credentials and database         |
| `CACHE_KEY_PREFIX`             | `ntplatform` | `redis`: first segment of every key (`<prefix>:<plugin id>:...`), one per host or environment         |

The memory backend lives in the API process: entries are lost on restart and not shared between
replicas. Past a plugin's half of either bound, its writes evict its own least recently used
entries. Past the whole bound, expired entries go first, then the least recently used entries of
the plugin that holds the most (the writer, on a tie): however many plugins write, one that holds
little keeps its entries. An entry larger than a plugin's half is refused and evicts nothing. A value whose JSON exceeds 1 MiB is refused by every backend (`MAX_CACHE_VALUE_BYTES`).

The Redis backend uses Bun's native client: Redis TTLs, tags as sorted sets scored by expiry (Lua
scripts keep them exact, drop expired members on each write and expire them with their last
entry), prefix invalidation with `SCAN` (never `KEYS`), a 2-second bound on each command, and the
connection closed when the host stops, after its plugins. A `CacheUnavailable` from Redis does not
mean nothing was written: a command that timed out may still have run. `SCAN MATCH` filters after
reading, so each prefix invalidation reads every key of the Redis database: give the cache a
database of its own (`redis://host:6379/2`), or a Redis of its own. It needs a standalone Redis 7+
or Valkey; Redis Cluster is not supported. Keep its `maxmemory-policy` at `noeviction` (the
default): under `allkeys-*` or `volatile-*`, Redis may evict a tag index while its entries live on,
and `invalidateTag` misses them. The API logs `cache.redis.eviction_unsafe` at startup when the
policy is another one (when Redis lets it read `CONFIG`). For development, `docker compose --profile redis up -d
redis` starts one on `127.0.0.1:${REDIS_HOST_PORT:-56399}`.

The repository's workspace installs every backend. The API's build leaves the optional ones out of
its bundle (`--external @neotamia/ntplatform-cache-redis`) and imports the chosen one from
`node_modules` when it starts. The production image installs only the backends of its
`CACHE_BACKENDS` build argument, `memory` by default: build it with
`--build-arg CACHE_BACKENDS=memory,redis` to ship the Redis backend (see
[Docker deployment](deploy/README.md#production)). With `CACHE_BACKEND=redis` and no Redis backend
installed, the API stops at startup with the `cache.backend.not_installed` event. A project built on
the packages that does not want Redis installs only `@neotamia/ntplatform-cache-memory` and deletes
the `redis` branch of `apps/api/src/cache.ts`: `bun check` resolves every `import()`, so the
package cannot go while that branch stays. `bun run test:modularity` checks that a project
built from the npm archives, and the API on `memory` up to serving requests, neither install nor
load any Redis code, and that the API's bundle inlines no optional backend.

#### Background jobs

A plugin that lists `Jobs` in `requires` declares its jobs with `defineJob` from
`@neotamia/ntplatform-sdk/jobs` (payload and result schemas, attempts, exponential or fixed backoff,
timeout, concurrency per host, rate limit per queue), opens its client with `connectJobs` and
starts their workers with `work`. It enqueues jobs now, later (`delay`) or once per idempotency
`key`, flows (a parent that runs once its children are done and reads their results with
`context.children`) and cron schedules. A plugin only sees its own queues. Disabling the plugin, or
stopping the host, stops its workers: a running job gets a grace period (5 seconds), is
interrupted and goes back to its queue without counting as an attempt, and runs again after the
restart. Delivery is at least once, so handlers must be idempotent. As for `enable`, a handler's
failure is stored and logged by its type only.

A few limits to know:

- A rate limit is a fixed window, as BullMQ's limiter: up to `2 x limit` jobs may start within one
  sliding `interval` that straddles two windows. Against an external quota (Google Places), keep a
  margin. Jobs that call the same API share one quota with `rateLimit: { key: "google-places" }`.
- A host that cannot renew a lease (its database or Redis does not answer) interrupts the handler
  at half of the lease, by its own clock, before another host may take the job. A host whose lease
  was taken anyway (its event loop was stuck past the lease) interrupts the handler at its next
  renewal, and its outcome is dropped: until then both run. Keep the lease (30 seconds by default)
  above the longest pause a host may take.
- A child that fails its parent (`onChildFailure: "fail"`) cancels its siblings that have not
  started: in the same transaction on PostgreSQL, just after on BullMQ (a sibling may still start,
  or all of them after a crash at that moment).
- `timeout` interrupts the handler; a promise only stops if it listens to its signal:
  `Effect.tryPromise({ try: signal => fetch(url, { signal }), catch: ... })`.
- Exponential backoffs stop growing at `backoff.maxDelay` (1 hour by default). Delays and timeouts
  are at most 2^31 - 1 ms (about 24.8 days).
- While no host enqueues a cron schedule, its due occurrence waits; the later ones are skipped.
- A plugin uninstalled for good leaves its waiting jobs and schedules behind: delete them with the
  backend's `purgePluginJobs`.

```ts
const enrich = defineJob({
  name: "enrich",
  payload: Schema.Struct({ placeId: Schema.String }),
  result: Schema.Struct({ rating: Schema.Number }),
  rateLimit: { limit: 10, interval: "1 second" },
  handler: ({ placeId }) => places.details(placeId),
});
const score = defineJob({
  name: "score",
  payload: Schema.Struct({ area: Schema.String }),
  handler: (_, context) => context.children(enrich).pipe(Effect.flatMap(saveScores)),
});

// In `enable`:
Effect.gen(function* () {
  const jobs = yield* connectJobs;
  yield* jobs.work(enrich, score);
  yield* jobs.enqueue(score, { area }, { key: area, children: ids.map(placeId => child(enrich, { placeId })) });
  yield* jobs.schedule(score, { name: "nightly", cron: "0 3 * * *", payload: { area } });
});
```

The API reads:

| Variable            | Default                     | Meaning                                                                                                    |
| ------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `JOBS_BACKEND`      | `postgres`                  | `postgres` (on `DATABASE_URL`), `bullmq` (on `REDIS_URL`) or `none` (no `Jobs` service: such plugins wait) |
| `REDIS_URL`         | none, required for `bullmq` | The cache's Redis URL (above); `REDIS_URL_FILE` reads it from a file                                       |
| `JOBS_REDIS_PREFIX` | `ntplatform`                | First part of every BullMQ key (`<prefix>:<plugin id>:<job>`): one per host group sharing a Redis          |

`postgres` is the default because the API needs PostgreSQL anyway: plugins get their jobs without
another service. The API imports the chosen backend only, with a dynamic import: under `postgres`
or `none`, nothing of BullMQ is loaded. A host whose chosen backend is not installed stops at
startup with the `jobs.backend.not_installed` event.

Install only the backend you use. In a host of your own, `bun add @neotamia/ntplatform-jobs-postgres`,
or `bun add @neotamia/ntplatform-jobs-bullmq` for BullMQ (with Effect as their peer). This
repository's workspace installs both, as the workshop of the packages; the API image installs only
those of its `JOBS_BACKENDS` build argument (`postgres` by default, see
[Docker deployment](deploy/README.md#images)).

- `@neotamia/ntplatform-jobs-postgres` keeps its tables in the `ntplatform_jobs` schema, migrated
  under an advisory lock with `runJobsMigrations` before the host serves traffic. Workers wake at
  once on any host through `LISTEN/NOTIFY` when a job becomes ready, and also poll every second
  (`pollInterval`) in case a notification was missed: at rest, two short indexed queries per
  queue and per poll.
- `@neotamia/ntplatform-jobs-bullmq` runs BullMQ on Bun's built-in Redis client, so neither
  `ioredis` nor another Redis driver is installed.

`bun run test:modularity` covers the jobs backends too: the API on `postgres` (from its sources
and from its bundle) and on `none` resolves no BullMQ code, an npm project on
`@neotamia/ntplatform-jobs-postgres` installs none, and the controls on `bullmq` show BullMQ
without any Redis driver.

#### Authentication

The HTTP layer asks one port, `RequestAbilities` (`@neotamia/ntplatform-http`), who sends each
request and what they may do: a `principal` (`id`, `displayName`, optional `email`, or nobody) and
a CASL ability. Plugins never see the port, only its answer: `Http.context(request)` gives them
`ability` and `principal`, whatever backend the host runs, and the host strips cookies and
`Authorization` from the requests it forwards. `GET /api/v1/me` answers
`{ principal, rules }` for the dashboard. The API picks the backend with `AUTH_BACKEND`:

| Value             | Who may do what                                                                                                                                                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `token` (default) | The bearer of `ADMIN_TOKEN` may do anything, as nobody in particular; anyone else nothing. The dashboard sends the token in development.                                                                                                                                  |
| `better-auth`     | [`@neotamia/ntplatform-auth-better-auth`](packages/auth-better-auth/README.md): accounts, cookie sessions, roles as CASL rules. A request with an `Authorization` header is still checked against `ADMIN_TOKEN` when set (machine clients), any other one by its session. |

Better Auth is imported dynamically, only when chosen: a token host never loads it. The API bundle
leaves the package out (`--external`): the repository's workspace installs it, the API image only
with `--build-arg AUTH_BACKENDS=token,better-auth` (the default, `token`, does not contain it), and
the web image adds the layer only with `--build-arg AUTH_BACKEND=better-auth` (it never contains
`better-auth` itself). An API started with `AUTH_BACKEND=better-auth` without the package stops at
once with the event `auth.backend.not_installed`. `bun run test:modularity` checks that the API with the admin token (from
its sources and its bundle) and an npm project built from the archives without the package neither
install nor load Better Auth, and that the bundle inlines none of it. It needs `BETTER_AUTH_SECRET` (at least 32 characters, or
`BETTER_AUTH_SECRET_FILE`) and `BETTER_AUTH_URL`, the API's public origin (`https:` outside
`localhost`). Sign-ins are rate limited per client address and per account (`AUTH_RATE_LIMIT`, on in
production), counted in the database so replicas share the counters. Production requires `AUTH_TRUSTED_PROXIES`:
`none` when clients reach the API directly, else the addresses or CIDR ranges of the reverse
proxies in front of it (their `AUTH_CLIENT_IP_HEADER`, `x-forwarded-for` by default, is read from
the right); a request whose client address cannot be known is refused. Its tables live in the
`ntplatform_auth` schema, migrated at start under their own
advisory lock. Nobody can sign up unless `AUTH_SIGN_UP=true`. A signed-in user may change their own
password (`POST /api/auth/change-password`, the current one required, every other session signed
out); accounts, roles, disabling and emails stay with the operators. Create the first
administrator, once, with the operator commands (the password is typed hidden, or piped):

```sh
bun run auth create-admin --email admin@example.com --name "Admin"
bun run auth grant operator@example.com example:editor
```

A plugin declares the subjects it owns and the roles it offers on them with
`definePlugin({ subjects: ["Note"], roles: defineRoles([...]) })`: no two plugins own one subject,
and a plugin's roles only name its own subjects. The host stores them as `<plugin id>:<role id>`,
kept in step with the plugin's code, and operators assign them.
Build the dashboard with the same `AUTH_BACKEND`: `better-auth` adds the sign-in page and the
session to the dashboard (its admin client then sends the cookie, never a token).

For plugin authors, with cookie sessions: a `GET` (or `HEAD`, `OPTIONS`) request passes no origin
check, and `SameSite=Lax` still sends the session cookie when another site links the user to a
page with a top-level `GET`. A `GET` route must therefore never change anything; only the other
methods are refused from an untrusted origin.

A project derived from this template that keeps the admin token removes Better Auth altogether:

- `apps/api`: the `@neotamia/ntplatform-auth-better-auth` dependency, `src/auth/` and
  `src/auth-cli.ts`, the `better-auth` lines of `src/index.ts` (the `loadBetterAuth` import and
  call, and the block that opens the backend), the `auth` script, and `src/auth-cli.ts` and the
  `--external` in the `build` script;
- `apps/web`: the dependency, `authLayers` in `nuxt.config.ts`, the layer's path in `tsconfig.json`,
  and the second half of the `typecheck` script;
- the root `auth` script, `playwright.auth.config.ts`, `apps/web/tests/e2e-auth/`, the API's
  `e2e-*` fixtures and the `AUTH_BACKENDS` lines of `docker/Dockerfile`; then `bun install`.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Uses

- [![bun][bun]][bun-url]
- [![elysia][elysia]][elysia-url]
- [![nuxt][nuxt]][nuxt-url]
- [![typescript][typescript]][typescript-url]
- [![tailwindcss][tailwindcss]][tailwindcss-url]
- [![postgresql][postgresql]][postgresql-url]
- [![docker][docker]][docker-url]
- [![git][git]][git-url]

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Architecture

```text
apps/api            playground host: plugin manager, plugin loader and HTTP layer
apps/web            Nuxt dashboard host, a thin app extending packages/dashboard
packages/sdk        public API plugins build against: `definePlugin`, `/http` (`Http` mount point,
                    Effect to RFC 9457), `/abilities` (CASL vocabulary plugins extend), `/cache`
                    (`Cache` service and the `CacheStore` port of backends)
packages/cache-*    cache backends: `cache-memory` (in-process LRU), `cache-redis` (Bun's Redis client)
packages/core       plugin registry, lifecycle and retries (`PluginManager`), discovery (`/discovery`)
packages/http       host HTTP layer: Elysia app, admin API, plugin gate, CORS, `RequestAbilities` port
packages/auth-better-auth
                    Better Auth backend of that port: accounts, sessions, roles, its dashboard layer
packages/contracts  framework-independent Effect schemas of the admin API
packages/api-client typed Eden client of the host routes (health, readiness, admin API)
packages/dashboard  Nuxt layer: dashboard shell, plugin admin pages, plugin layer discovery
packages/database   Drizzle schema, migrations and repositories
packages/jobs-*     backends of the SDK's `/jobs` port: `jobs-postgres` (no Redis), `jobs-bullmq`
packages/config     shared TypeScript configuration
packages/test-utils reusable test helpers, and the contract suite every jobs backend passes
plugins/example     example plugin: a small hexagonal domain, v1 routes and a periodic task
```

`packages/contracts` describes the admin API with Effect schemas, which `standard()` wraps for Elysia
without coupling the package to it; the dashboard checks answers against the same schemas. The
dashboard calls the host through `packages/api-client`, an Eden client typed from `packages/http`,
so every host built on that layer gets the same client. Eden lives in its own package because
Elysia has an optional peer dependency on TypeScript: a workspace that also declares the Vue
compiler's TypeScript 6 would install a second Elysia whose types no longer match. A plugin
that serves HTTP imports `@neotamia/ntplatform-sdk/http`, which needs `elysia` and `@casl/ability`
installed next to the SDK (both are optional peer dependencies, unused by the SDK's other entry
points). Tests live outside production code under `tests/unit`, `tests/integration` and `tests/e2e`.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- GETTING STARTED -->

## Getting Started

### Prerequisites

You will need to install the following tools to run the project:

- [Bun 1.5.0][bun-url] exactly. With [mise](https://mise.jdx.dev/), run `mise install`.
- [Docker Engine with Docker Compose][docker-url].
- [Git][git-url].

The repository also ships a devcontainer (`.devcontainer/`) with Bun, Git and PostgreSQL ready to
use.

### Use the npm packages

After the first release, install the packages your workspace imports. For example, in a plugin
that defines a service, install the SDK and its Effect peer. Match peer versions to the release.

```sh
bun add @neotamia/ntplatform-sdk 'effect@^4.2.2'
```

An API can compose `@neotamia/ntplatform-core`, `@neotamia/ntplatform-http` and
`@neotamia/ntplatform-database`, plus the cache backend it chose (`@neotamia/ntplatform-cache-memory`
or `@neotamia/ntplatform-cache-redis`), the jobs backend it chose
(`@neotamia/ntplatform-jobs-postgres` or `@neotamia/ntplatform-jobs-bullmq`) and, for accounts and
roles, `@neotamia/ntplatform-auth-better-auth`. For a Nuxt application, extend
[`@neotamia/ntplatform-dashboard`](packages/dashboard/README.md), preceded by the authentication
layer `@neotamia/ntplatform-auth-better-auth/dashboard` when the API runs Better Auth. The host
client and shared
schemas are available as `@neotamia/ntplatform-api-client` and `@neotamia/ntplatform-contracts`.

Install the shared peers in the host so plugins use the same runtime. The dashboard shares
Nuxt, `@nuxt/ui`, `tailwindcss`, Vue, Vue Router, Effect, `@casl/ability` and `@casl/vue` with
its host. Check each package's `peerDependencies` for compatible versions, especially for
Elysia and Drizzle RCs.

The packages ship TypeScript sources for Bun and Nuxt. Your project's `tsconfig` applies
to imported sources, so stricter options such as `exactOptionalPropertyTypes` can surface
additional type errors. See the [release guide](CONTRIBUTING.md#npm-releases) to inspect a
tarball before publication.

### Installation

Clone the project and install its locked dependencies.

#### Clone & install

```sh
git clone git@github.com:NeoTamia/NTPlatform.git
cd ntplatform
cp .env.example .env
bun install --frozen-lockfile
```

Start PostgreSQL and apply the database migrations:

```sh
docker compose up -d postgres
bun run db:migrate
```

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- USAGE -->

## Usage

### Running

Run the API and frontend in development mode:

```sh
bun run dev
```

The frontend is available at <http://localhost:3000> and the API at
<http://localhost:8080>. `GET /health` reports process liveness and `GET /ready` reports database
readiness.

#### Local HTTPS URLs with Nook

The `dev` scripts go through [`@neotamia/nook-run`](https://github.com/NeoTamia/NTNook). With
Nook and its Caddy prepared, `bun run dev` serves the frontend at
<https://web.ntplatform.localhost> and the API at <https://api.ntplatform.localhost>;
Nook allocates the ports and prints the URLs. Without Nook, the same command warns and falls back
to the localhost ports above.

At the root, `nook-run --runner` keeps Turbo as the task runner and each app's `dev` script joins
its session. The root `nook.toml` declares the apps, points the frontend at the API and lets the
API accept `*.ntplatform.localhost` origins. Both apps still read the root `.env` for
everything else. `bun run dev` inside `apps/api` or `apps/web` starts that app alone with the same
URL; a standalone frontend uses the `NUXT_PUBLIC_API_BASE_URL` value from `.env`.

Put personal settings in an ignored root `nook.local.toml`. For a concurrent Git worktree, isolate
its URLs with:

```toml
format_version = 2
worktree = true
```

Worktree mode isolates names and processes, not the database.

Run the complete stack in containers, with hot reload of the bind-mounted source, with:

```sh
docker compose up --build
```

Stop it without deleting PostgreSQL data with `docker compose down`. Running
`docker compose down --volumes` permanently removes the local database volume.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

### Validation

```sh
bun run check             # format, lint, types, unit tests and builds (also: bun check)
bun run test:integration  # requires the test PostgreSQL database and TEST_REDIS_URL
bun run test:modularity   # packs the npm archives, checks unchosen backends stay out (test database)
bun run test:e2e          # dashboard browser journeys (the admin API is mocked)
```

Integration commands refuse to use a database whose name does not contain `test`. The Redis
integration tests write only under a key prefix of their own run and remove it afterwards; start a
Redis with `docker compose --profile redis up -d redis` for the `TEST_REDIS_URL` of `.env.example`.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- BUILD -->

## Build

Build every application and shared package with:

```sh
bun run build
```

The API and packages emit their artifacts to `dist`. Nuxt emits its Bun-compatible Nitro server to
`apps/web/.output`.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTAINERS AND RELEASES -->

## Containers and releases

`docker/Dockerfile` produces separate production `api` and `web` targets and
`docker/Dockerfile.dev` the development image. The API applies migrations under a PostgreSQL
advisory lock before listening. `compose.yaml` runs the development stack with hot reload. `compose.production.yaml` demonstrates digest-pinned deployment with read-only
containers, file-backed secrets and separated networks. See [Docker deployment](deploy/README.md) for setup and updates.

Pull requests and pushes run quality, integration, browser and security workflows. Release Please
tracks Conventional Commits on `dev` and maintains a version, tag and changelog for each of the
seven npm packages and both playground apps. The release workflow publishes the released libraries
to npm. NeoTamia's GitFlow workflow promotes releases to `main`. Only `api-v*` and `web-v*` tags
publish images to GHCR.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- CONTRIBUTING -->

## Contributing

Contributions are what make the open source community such an amazing place to learn, inspire and
create. Any contributions you make are **greatly appreciated**.

Read the [contributing guide][contributing-url] to learn how to contribute to the project.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- SECURITY -->

## Security

Report vulnerabilities through the private process described in the [security policy][security-url],
never through a public issue.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- LICENSE -->

## License

Distributed under the GNU General Public License v3.0. See [LICENSE][license-url] for more
information.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Authors

<table>
    <tbody>
        <tr>
            <td align="center"><a href="https://github.com/alwyn974/"><img src="https://avatars.githubusercontent.com/u/47529956?v=4?s=100" width="100px;" alt="Alwyn974"/><br /><sub><b>Alwyn974</b></sub></a><br /></td>
        </tr>
    </tbody>
</table>

<!-- MARKDOWN LINKS & IMAGES -->
<!-- https://www.markdownguide.org/basic-syntax/#reference-style-links -->

[contributors-shield]: https://img.shields.io/github/contributors/NeoTamia/NTPlatform.svg?style=for-the-badge
[contributors-url]: https://github.com/NeoTamia/NTPlatform/graphs/contributors
[forks-shield]: https://img.shields.io/github/forks/NeoTamia/NTPlatform.svg?style=for-the-badge
[forks-url]: https://github.com/NeoTamia/NTPlatform/network/members
[stars-shield]: https://img.shields.io/github/stars/NeoTamia/NTPlatform.svg?style=for-the-badge
[stars-url]: https://github.com/NeoTamia/NTPlatform/stargazers
[issues-shield]: https://img.shields.io/github/issues/NeoTamia/NTPlatform.svg?style=for-the-badge
[issues-url]: https://github.com/NeoTamia/NTPlatform/issues
[license-shield]: https://img.shields.io/github/license/NeoTamia/NTPlatform.svg?style=for-the-badge
[license-url]: https://github.com/NeoTamia/NTPlatform/blob/main/LICENSE
[product-screenshot]: https://avatars.githubusercontent.com/u/116024069?s=200&v=4
[contributing-url]: CONTRIBUTING.md
[security-url]: SECURITY.md
[bun]: https://img.shields.io/badge/bun_1.5-%23000000.svg?style=for-the-badge&logo=bun&logoColor=white
[bun-url]: https://bun.sh/
[elysia]: https://img.shields.io/badge/elysia_1.4-%23F06292.svg?style=for-the-badge&logo=bun&logoColor=white
[elysia-url]: https://elysiajs.com/
[nuxt]: https://img.shields.io/badge/nuxt_4-%2300DC82.svg?style=for-the-badge&logo=nuxt&logoColor=white
[nuxt-url]: https://nuxt.com/
[typescript]: https://img.shields.io/badge/typescript-%233178C6.svg?style=for-the-badge&logo=typescript&logoColor=white
[typescript-url]: https://www.typescriptlang.org/
[tailwindcss]: https://img.shields.io/badge/tailwind_css_4-%2306B6D4.svg?style=for-the-badge&logo=tailwindcss&logoColor=white
[tailwindcss-url]: https://tailwindcss.com/
[postgresql]: https://img.shields.io/badge/postgresql-%234169E1.svg?style=for-the-badge&logo=postgresql&logoColor=white
[postgresql-url]: https://www.postgresql.org/
[docker]: https://img.shields.io/badge/docker-%232496ED.svg?style=for-the-badge&logo=docker&logoColor=white
[docker-url]: https://www.docker.com/
[git]: https://img.shields.io/badge/git-%23F05032.svg?style=for-the-badge&logo=git&logoColor=white
[git-url]: https://git-scm.com/
