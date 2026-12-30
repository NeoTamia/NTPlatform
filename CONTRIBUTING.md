# Contributing

Thank you for improving this project. By participating, you agree to follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Development setup

Install Bun `1.5.0`, Git and Docker. With [mise](https://mise.jdx.dev/), `mise install` installs the
Bun version pinned in `mise.toml`. Then run:

```bash
cp .env.example .env
bun install --frozen-lockfile
docker compose up -d postgres
bun run db:migrate
```

Start the apps with `bun run dev`. With Nook installed, it serves them on local HTTPS URLs (see the README).
Keep personal Nook overrides in `nook.local.toml`, which Git ignores.

Alternatively, open the repository in its devcontainer, which provides Bun, Git and PostgreSQL and
installs dependencies on creation, or run the whole stack with hot reload through
`docker compose up --build`. See [Docker deployment](deploy/README.md) for the container layout.

Dependency versions live once, pinned exactly, in the root `workspaces.catalog` of `package.json`.
To add one, put its exact version in the catalog, reference it as `"catalog:"` in the workspace that
uses it, then run `bun install`; `workspace:*` is reserved for internal packages. The isolated linker
only exposes what a workspace declares, and `bun run deps:check` rejects duplicate copies.

## GitFlow

- `main` is the latest stable release.
- `dev` is the integration branch.
- Start `feature/*`, `bugfix/*` and `experimental/*` branches from `dev`.
- Start urgent `hotfix/*` branches from `main` and merge them back into both branches.
- Open ordinary pull requests against `dev`.
- Release Please versions each app and shipped package on its own (`api-v1.2.0`, `contracts-v0.3.0`),
  with a `CHANGELOG.md` per component, and the NeoTamia GitFlow workflow promotes releases.
- A commit counts for a component only through the files it changes under that component's
  directory. Root-only changes (the catalog in `package.json`, `bun.lock`, `docker/`, workflows)
  release nothing on their own. To ship one, push an empty commit to `dev`, for example
  `git commit --allow-empty -m "fix(docker): ship the new base image"`: Release Please counts an
  empty commit for every component, so each one gets a patch release.

## npm releases

Run `bun run pack:npm` from the root with Bash, jq and tar installed. Inspect the archives in
`dist/npm/` with `tar -tzf dist/npm/sdk.tgz` or `npm publish ./dist/npm/sdk.tgz --dry-run`.
The packer uses the public libraries in `release-please-config.json`. Bun resolves catalog and
workspace versions in a temporary workspace. Each archive carries the root license, the package's
public files and a manifest without development scripts or dependencies. Keep the package's
`files` list and the dependency order in `tooling/publish-npm.sh` current when adding a library.

Declare shared runtimes in both `peerDependencies` and `devDependencies` with `catalog:`.
The packer derives the public peer ranges from the exact catalog pins. Stable peers accept
compatible updates within the major version. Release candidates accept newer candidates up
to, but excluding, the stable version. The host apps install the shared runtimes directly.

A package whose optional peers the workspace must not link lists them under
`publishConfig.peerDependencies` (and `publishConfig.peerDependenciesMeta`): the packer moves them
to the published manifest only. `auth-better-auth` does so for the runtimes of its Nuxt layer
(Nuxt, Vue, Nuxt UI and the dashboard): Bun links an optional peer whenever the install has it, and
would resolve them in a server package against TypeScript 7, next to the Vue compiler's copies.

Release Please uses the `RELEASE_PLEASE_PRIVATE_KEY` organization secret to manage the release PR
on `dev`. Before merging that PR, check its versions and the refreshed `bun.lock`. The npm job
checks the release tags against the workflow commit and publishes only released library paths.
Applications, the example plugin, configuration and test helpers stay private.

### First publication

1. Before merging the first release PR, add a short-lived, **stage-only** npm token with access
   to create packages in `@neotamia` as `NPM_STAGE_TOKEN` in the GitHub `release` environment.
   Restrict deployments to `dev`.
2. With this secret present the job runs [npm stage publish](https://docs.npmjs.com/staged-publishing/).
   New names get public placeholders. Review and approve the staged archives on npm in dependency
   order (sdk, cache-memory, cache-redis, core, contracts, database, jobs-postgres, jobs-bullmq, http,
   auth-better-auth, api-client, dashboard). Remove the secret and revoke the token after bootstrap.
3. Before each package's next release, configure its [trusted publisher](https://docs.npmjs.com/trusted-publishers/)
   for GitHub Actions, owner `NeoTamia`, repository `NTPlatform`, workflow `release-please.yaml`,
   environment `release`. Allow direct `npm publish`. Set this up within two days of the first
   OIDC publish for that package to avoid expiry.

Without the bootstrap secret the job uses OIDC. To recover from a partial failure, resolve pending
stages first, then rerun the failed npm job on the original release run. It skips published versions
with matching integrity and stops on a conflicting archive.

## Quality commands

```bash
bun run format
bun run lint
bun run typecheck
bun run test:unit
bun run test:integration
bun run test:e2e
bun run build
```

Bun's built-in `bun fmt`, `bun lint` and `bun check` are the only formatter, linter and type
checker. Their shared configuration lives in `bunfig.toml` and the workspace `tsconfig.json` files.
Oxlint lints the script blocks of Vue SFCs only (`bun run lint:vue`), until `bun lint` can parse
them. Do not add Prettier or ESLint. TypeScript remains strict; prefer `unknown` over
`any`, validate every external boundary and keep environment access in application configuration
layers.

See [CODING_STANDARDS.md](CODING_STANDARDS.md) for code, runtime and dependency conventions.

## Monorepo boundaries

- Applications may depend on packages; packages never depend on applications, except `api-client`,
  which imports only the API's generated type declarations.
- Shared contracts stay independent from Elysia, Nuxt and persistence.
- Database packages contain no HTTP logic.
- Frontend packages never import database code.
- Public package exports must not expose private file paths.

## Tests

- Unit tests cover isolated behavior and use `*.test.ts`.
- Integration tests cover PostgreSQL and HTTP boundaries and use `*.integration.test.ts`.
- E2E tests cover critical browser journeys and use `*.e2e.ts`.
- Tests are examples; extend them when requested by the derived project.
- Fixtures must not contain real credentials, addresses or tokens.

## Conventional Commits

Use `type(scope): imperative subject`. Accepted types are `feat`, `fix`, `docs`, `test`, `refactor`,
`perf`, `build`, `ci`, `chore` and `revert`. Mark incompatible changes with `!` and a
`BREAKING CHANGE:` footer.

## Pull requests

Keep a pull request focused and explain why the change is needed. Link its issue, document migrations
or compatibility impact, update relevant documentation and include the exact commands used to verify
the result. Never include generated output, caches, `.env` files or secrets.

Security vulnerabilities must follow [SECURITY.md](SECURITY.md) instead of the public issue tracker.
