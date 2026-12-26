# @neotamia/ntplatform-auth-better-auth

Better Auth backend of NTPlatform: accounts with an email and a password, cookie sessions, and
roles whose rules become the caller's CASL ability. It implements the HTTP layer's
`RequestAbilities` port, so plugins keep reading `Http.context(request)` (`ability`, `principal`)
and never depend on Better Auth.

A project that does not choose it does not install it: nothing in `@neotamia/ntplatform-http`,
`-core` or `-sdk` depends on it. The repository's playground hosts (`apps/api`, `apps/web`) install
it so that `AUTH_BACKEND` can choose at runtime, and load it only when chosen: the API imports it
dynamically, so that the choice stays a configuration:

```ts
if (process.env.AUTH_BACKEND === "better-auth") {
  const { createBetterAuthBackend, migrateAuth } = await import("@neotamia/ntplatform-auth-better-auth");
  await migrateAuth(databaseUrl);
  const backend = createBetterAuthBackend({ databaseUrl, secret, baseURL, trustedOrigins });
  await backend.ensurePlatformRoles();
  // backend.abilities: the RequestAbilities layer; backend.routes: Better Auth's /api/auth/*
  // (createHttpApp's `hostRoutes`, with `corsCredentials: true`).
}
```

`apps/api` in the NTPlatform repository is the reference host (`src/auth/better-auth.ts`).

## Storage

The tables live in the host's own schema, `ntplatform_auth`: Better Auth's `user`, `session`,
`account` and `verification` (through its Drizzle adapter), then `role` (an id, a name and a list
of `PlatformRule`s) and `user_role`. `migrateAuth` applies the migrations under a session advisory
lock of their own and records them in `ntplatform_migrations.ntplatform_auth`, from the package's
own `auth-migrations/` (`AUTH_MIGRATIONS_FOLDER`, resolved relative to its code): a host that
bundles its code leaves the package out of the bundle (`--external`), as `apps/api` does.

## Roles

- `platform-admin` grants every action on every subject. The backend creates it, and resets its
  rules, at each start.
- A plugin declares the subjects it owns and offers roles on them:
  `definePlugin({ subjects: ["Note"], roles: defineRoles([...]) })`. A plugin's role may only name
  its own subjects, and plugins only as `{ id: "<its id>" }`. Two plugins cannot own one subject:
  the first one to declare it is recorded in `ntplatform_auth.plugin_subject`, and the host's
  plugin manager refuses any other plugin that claims it (`subjectOwner`), whichever loads first and
  on every replica. When two plugins claim a subject nobody recorded yet, the second is refused
  and the subject is contested: neither plugin's roles may grant it while the refused plugin's
  package stays as it was. Once it is removed or no longer claims the subject (or the first one
  goes), the survivor owns the subject at the next sync. A claimant refused because a record names
  the owner changes nothing for that owner. A claimant of several subjects is refused once, for all
  of them: the error lists every subject and its owner, and each unrecorded one is contested.
  Plugin packages are discovered in code point order, not the filesystem's.
- `syncPluginRoles(manager.declarations)` stores them as `<plugin id>:<role id>`, from the plugin's
  code at every start and every change: the plugin owns its roles. A stored plugin role that no
  registered plugin declares validly any more (its plugin was removed, or its rules no longer pass)
  keeps its holders and grants nothing, until a plugin declares it again. Several replicas must run
  the same plugins, or each sync undoes the other's.
- Operators define their own roles, with kebab-case ids (`defineRole`; `plugin:role` ids belong to
  plugins), and assign roles (`grantRole`, `revokeRole`).

A user's ability is the union of the rules of their roles. CASL lets a later rule win, so the order
decides who may deny: plugins' roles come first, then the operators' (each by id), so that an
operator's denial overrides a plugin's grant, never the reverse. `platform-admin` grants everything
whatever else its holder has: no role can restrict it.

A request with a session cookie costs the session lookup and, at most every `rolesCacheSeconds`
(5 by default), one query for the user's roles: an instance forgets a user's rules as soon as it
changes one of their roles, and a change made elsewhere (another replica, an operator command)
shows within that delay.

## Rate limiting

Better Auth limits its routes per client and path (3 sign-ins every 10 seconds, for instance),
counted in `ntplatform_auth.rate_limit` so that every replica shares the counters (`rateLimit`, on
by default). Better Auth only reads client addresses from headers; the backend resolves the address
itself and hands Better Auth that single value in a header of its own, removed from every incoming
request:

- `clientAddress: { trustedProxies: "none" }`: clients reach the API directly, the socket's peer is
  the client (the host's `HostRouteContext.socketAddress`).
- `clientAddress: { trustedProxies: ["10.0.0.0/8"], header: "x-forwarded-for" }`: the proxies' header
  is read from the right, and the first hop that is not a trusted proxy is the client. A client may
  write any hop on the left, never the one a trusted proxy appends.

A request whose address cannot be known (no listener, or a chain that is not made of addresses) is
refused with `503 CLIENT_ADDRESS_UNKNOWN` instead of sharing one counter with everybody.

On top of the limits per address, each account has its own (`ntplatform_auth.account_limit`): 10
sign-ins with one email and 5 password changes of one user every 15 minutes, whatever addresses
they come from (`429 TOO_MANY_REQUESTS`, logged `auth.rate_limit.account`). A success clears the
account's count. A stranger can therefore lock an account out for 15 minutes by failing on purpose:
that is the price of stopping a guesser spread over many addresses.

## Sessions and requests

- Sign-in at `POST /api/auth/sign-in/email`; sign-up stays closed unless `allowSignUp`.
- The session cookie is `HttpOnly` and `SameSite=Lax` by default. Over `https:` it is
  `__Host-ntplatform.session_token`: `Secure`, `Path=/` and no `Domain`, so no other subdomain can
  set or shadow it; over `http:` (localhost only) it is `ntplatform.session_token`. Every request
  reads the session from the database (no cookie cache): a sign-out ends access at once.
- Disabling an account, revoking its sessions and changing its password (the operator's or the
  user's) delete its sessions and bump its credential version. A session is refused (anonymous for
  the platform API, `null` from `/api/auth/get-session`) when its account is disabled or when it was
  created under an older version: a sign-in checked just before the change cannot keep the session
  it inserts just after. A session created while its account changes is deleted once inserted.
- A request that may change something (any method but `GET`, `HEAD`, `OPTIONS`) only uses the
  cookie when its `Origin` (or `Referer`) is trusted: the base URL or one of `trustedOrigins`.
  Otherwise the caller is anonymous. Better Auth's own endpoints check the same list, and the
  backend keeps that check on even when `NODE_ENV` is `test`, where Better Auth turns it off.
- Self-service is the password only: a signed-in user changes it at `POST /api/auth/change-password`
  with the current one (12 to 128 characters, as for every account), from a trusted origin, rate
  limited like the sign-in; every other session of the account ends, whatever the request asks,
  and the device that changed it gets a new session. Everything else stays with the operators:
  creating accounts, roles, disabling, email and names. Routes the backend does not offer answer
  404: `update-user`, `change-email`, `delete-user`, the password reset and the email verification
  (nothing sends mail yet).
- A safe request (`GET`, `HEAD`, `OPTIONS`) passes no origin check, and `SameSite=Lax` sends the
  cookie with a top-level `GET` from another site: no `GET` route may change anything.
- Better Auth's errors become RFC 9457 problem documents: its error code as `code` (its slug as
  `type`), a title per code, the host's `requestId`. Its messages stay out.

## Operator commands

`runAuthCli` (`./cli`) runs them against a backend; `apps/api` exposes them as `bun run auth`.
Passwords are never arguments: they are read from the standard input, hidden in a terminal.

```text
create-admin --email <email> --name <name>   an administrator, while nobody holds platform-admin
create-user --email <email> --name <name>    an account without any role
roles                                        the roles and their rules
define-role <id> --name <name> --rules <file.json> [--description <text>]
grant <email> <role> / revoke <email> <role> / user-roles <email>
disable-user <email> / enable-user <email>   a disabled account cannot sign in; its sessions end
revoke-sessions <email>                      end every session of an account
set-password <email>                         a new password, and the account's sessions end
```

## Dashboard

`@neotamia/ntplatform-auth-better-auth/dashboard` is a Nuxt layer: the sign-in page, the account
and its sign-out in the sidebar, and the signed-in user's rules (from `GET /api/v1/me`) as the
dashboard's ability. Extend it before `@neotamia/ntplatform-dashboard`, only when the API runs this
backend. It loads no Better Auth code in the browser. With it, the admin client sends the session
cookie (`credentials: "include"`) and never a token.

The layer's runtimes (`@neotamia/ntplatform-dashboard`, `nuxt`, `vue`, `@nuxt/ui`) are optional
peers: a host that only runs the server side installs none of them.

Under an isolated linker (Bun's, pnpm's), this server package has no Vue of its own: map `vue` to
the host's in the host's `typescript.tsConfig` to type check the layer (see `apps/web`).
