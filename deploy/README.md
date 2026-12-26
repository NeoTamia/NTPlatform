# Docker deployment

## Images

`docker/Dockerfile` builds the production `api` and `web` targets from the repository root, for example `docker build -f docker/Dockerfile --target api .`. Both run as the unprivileged `bun` user and install dependencies with the frozen lockfile and without lifecycle scripts.

The `api` image bundles the API but not the jobs backends: it installs those of the `JOBS_BACKENDS`
build argument (comma-separated, `postgres` by default) and imports the one `JOBS_BACKEND`
chooses (see the README). The default image holds neither BullMQ nor its package. For BullMQ, build
with `docker build -f docker/Dockerfile --target api --build-arg JOBS_BACKENDS=postgres,bullmq .`
and set `JOBS_BACKEND=bullmq` with `REDIS_URL` or `REDIS_URL_FILE`. An image without the chosen
backend stops at startup with the `jobs.backend.not_installed` event.

`docker/Dockerfile.dev` builds the development image used by `compose.yaml` and the devcontainer. It contains Bun, Git and curl but no source code: the repository is bind-mounted at `/workspace`.

## Local stack

Run `docker compose up --build`. PostgreSQL starts first and a one-shot `deps` service syncs the `node_modules` volumes with the lockfile. The API then runs `bun --watch` and applies pending migrations under a session advisory lock on a dedicated connection before listening; the Nuxt dev server starts after API readiness succeeds. Both reload when files change on the host.

Dependencies live in named volumes rather than in the host checkout, so host and container installs never mix. After changing dependencies, run `docker compose up deps`; to start from a clean install, remove the volumes with `docker compose down --volumes`, which also deletes the local database.

Concurrent API starts wait up to 60 seconds for the migration lock. Failed migrations roll back and prevent API startup. Compose restarts the failed API. The API database role needs schema migration privileges; use a separate deployment role in derived projects that require stricter privilege separation.

## Plugins

The API image ships the repository's plugins in `/app/plugins`, with their production dependencies
only (the `api-plugins` stage), owned by root. The bundled API does not contain them: the loader
imports them at runtime. The image trusts them by id (`PLUGINS_DIR=/app/plugins` and
`PLUGINS_ALLOW_IDS=example` are set in the image; list your own plugins' ids there in a derived
project). `PLUGINS_WATCH` is off in production, so a new or removed plugin means a restart; an
installed plugin whose code changed in a mounted volume reloads with
`POST /api/v1/plugins/<id>/reload`. Turned on, the watch reloads a package as the
[README](../README.md#plugins-of-the-api) says: touching a `package.json` retries only a package
that failed to load.

The allowlist is an OR: a package loads when its id is in `PLUGINS_ALLOW_IDS` or its real path is
below one of `PLUGINS_ALLOW_PATHS`. That is why the image does not trust `/app/plugins` as a path: a
directory mounted there would then be trusted as a whole, whatever ids are listed.

To run other plugins, mount a directory over `/app/plugins` (read-only is enough), each package
with its `node_modules` installed (`bun install --production` in the package), and list the ids to
load:

```yaml
api:
  volumes:
    - ./plugins:/app/plugins:ro
  environment:
    PLUGINS_ALLOW_IDS: example,greeter
```

Only `example` and `greeter` load; any other package of the volume is refused before its code runs.
An id is what a package claims to be, though: whoever can write to the volume can ship a package
that claims one of them. To trust the whole volume instead, set `PLUGINS_ALLOW_PATHS: /app/plugins`.
Whatever loads runs with the API's privileges.

Stopping: on `SIGTERM` the API stops its plugins within 15 seconds, then closes its database pool (5
seconds at most); `stop_grace_period` is 30 seconds. First the plugin manager halts: an operation
that holds it (an admin `enable`, an install or an upgrade by the watcher) stops waiting, its plugin
fails as `interrupted`, and the migrations that run are cancelled. The migration session is
terminated (`pg_terminate_backend`), so PostgreSQL rolls back its transaction, which holds every
pending migration of the plugin, and releases its advisory lock: no migration is left half applied,
and the next start runs them again. When the termination cannot run (the role has no connection
left, or the server reached `max_connections`; logged as `plugin migration session not terminated`),
the session sees its client gone within a second (`client_connection_check_interval`) and ends the
same way, only after the cancelled run returned. Then the watcher and the retries stop (waiting at
most 5 seconds for them), and the plugins stop, those that do not depend on each other in parallel,
the ones that require a service before its provider. A release still running at the end of the
budget goes on in the background, as one past `disableTimeout` does, until the process exits: the
runtime is disposed and the process ends without waiting for it, so it is cut wherever it is. Open
connections still left a second after the plugins stopped are cut. A 25 second deadline remains as a
last resort: it exits with status 1 (logged as `shutdown.deadline`) if the database does not answer
while the pool closes.

What is not cut: a migration that committed before its session was terminated stays applied (an
upgrade cut after its migrations started keeps the new version, whose migrations the next start runs
again, a no-op if they had committed), and loading a plugin module (the watcher waits for it,
bounded by its `loadTimeout`) goes on until the process exits. A `SIGTERM` before the API listens
(its own migrations, then the first start of the plugins) ends the process at once, without
cancelling: the migration session sees its client gone within a second, then rolls back and releases
its lock. Migrations that never end, outside a shutdown, keep their plugin out of the automatic
retries until the API restarts (logged once).

## Production

1. Publish the API and web images with the OCI workflow. Pull requests build and scan without publishing. Publication requires successful format, lint, type and build checks.
2. Copy `deploy/production.env.example` to `deploy/production.env`, fill in both image digests, the registry and public origins.
3. Create `deploy/secrets/database_url` and `deploy/secrets/postgres_password` with restricted filesystem permissions. The database URL must use the `postgres` hostname, database `app`, user `app`, and the same password (URL-encoded in the URL).
4. Put an HTTPS reverse proxy on the Compose `edge` network, routing the frontend to `web:3000` and the API to `api:8080`. This Compose file intentionally publishes no host ports. Set the browser API URL and CORS origin to those public HTTPS origins.
5. Deploy from the repository root:

```sh
docker compose --env-file deploy/production.env -f compose.production.yaml pull
docker compose --env-file deploy/production.env -f compose.production.yaml up -d --wait --wait-timeout 180
docker compose --env-file deploy/production.env -f compose.production.yaml ps
docker compose --env-file deploy/production.env -f compose.production.yaml logs --tail=100 api
```

The API caches in its own memory by default, and the image ships only that backend. To share a cache between replicas, build the image with the Redis backend, `docker build -f docker/Dockerfile --target api --build-arg CACHE_BACKENDS=memory,redis .` (the image then holds `@neotamia/ntplatform-cache-redis` in `node_modules`), add a Redis to the stack and set `CACHE_BACKEND=redis` on the `api` service, with `REDIS_URL_FILE` pointing to a secret that holds the URL (see the README's cache section). An image built without it refuses `CACHE_BACKEND=redis` at startup with the `cache.backend.not_installed` event.

Keep `deploy/production.env` and `deploy/secrets/` outside version control. Health checks report readiness; JSON API logs include a server-generated request ID also returned in `x-request-id` and error responses. Only explicit operational fields are logged, not payloads or raw exception messages.

### Accounts and roles

The production stack runs without any account by default: the admin token is not set, so the admin API refuses everyone. To sign in with accounts (`@neotamia/ntplatform-auth-better-auth`):

1. Build the API image with `--build-arg AUTH_BACKENDS=token,better-auth`: the default image (`token`) does not contain the backend, and an API asked for it there stops at startup with the `auth.backend.not_installed` event. Build the web image with `--build-arg AUTH_BACKEND=better-auth`: the dashboard's sign-in page is chosen at build time (the web image never contains `better-auth` itself). The OCI workflow builds the defaults: pass these arguments in a derived project's workflow, or build the images yourself.
2. Give the API `AUTH_BACKEND=better-auth`, `BETTER_AUTH_URL` (the API's public HTTPS origin) and `BETTER_AUTH_SECRET_FILE` pointing to a Compose secret of at least 32 random characters, the same for every API replica.
3. Tell the API which proxy stands in front of it with `AUTH_TRUSTED_PROXIES`: the address or CIDR range of the reverse proxy on the `edge` network (for example the network's subnet). The API refuses to start in production without it. Sign-ins are rate limited per client address, which the API reads from the proxy's `X-Forwarded-For` (or `AUTH_CLIENT_IP_HEADER`) from the right: make the proxy append the client's address, and never expose the API without it, or every client would count as the proxy. Use `none` only when clients reach the API directly.
4. Create the first administrator once, from the running API container: `docker compose --env-file deploy/production.env -f compose.production.yaml exec api bun dist/auth-cli.js create-admin --email <email> --name <name>`. The command reads the password from the terminal without echo, refuses to run while anyone holds `platform-admin` (it works again once nobody does, to recover a lost administrator), and never creates a default account.

Session cookies are `HttpOnly`, `Secure` and `SameSite=Lax`: serve the dashboard and the API on the same site (`app.example.com` and `api.example.com`).

## Updates

Replace the image digests and repeat the deployment commands. Keep migrations backward compatible so the previous API image can still use the updated schema. An application rollback means restoring the previous image digests; it does not reverse database migrations. Never remove the PostgreSQL volume during an update.

## Template updates

Template Sync merges the selected shared files using a three-way merge. Application code and workflows are excluded. Review workflow changes from the source template manually; the generated project owns its CI permissions and delivery configuration. After a dependency sync, regenerate `bun.lock` with `bun install` and commit it with the manifests.
