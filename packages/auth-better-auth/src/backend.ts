/**
 * The Better Auth backend: accounts with an email and a password, cookie sessions, and roles that
 * turn into the caller's CASL ability. The host mounts its routes (`/api/auth/*`), provides its
 * `RequestAbilities` layer to the HTTP layer, and plugins only ever see `Http.context(request)`.
 *
 * @module
 */
import { createDatabase, type Database } from "@neotamia/ntplatform-database";
import { RequestAbilities, type HostRoute, type RequestCaller } from "@neotamia/ntplatform-http";
import { createPlatformAbility, type PlatformRule } from "@neotamia/ntplatform-sdk/abilities";
import type { Principal } from "@neotamia/ntplatform-sdk/http";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { createAuthMiddleware } from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { and, eq, isNotNull, ne, notInArray, sql } from "drizzle-orm";
import { Effect, Layer } from "effect";
import {
  CLIENT_ADDRESS_HEADER,
  resolveClientAddress,
  trustedProxyList,
  type ClientAddressOptions,
} from "./client-address";
import {
  cookiesUsable,
  isAllowedOrigin,
  problemResponse,
  requestOrigin,
  withProblemErrors,
  type OriginMatcher,
} from "./http";
import {
  PLATFORM_ADMIN_ROLE,
  isOperatorRoleId,
  pluginRoleId,
  pluginRoleProblem,
  rulesOfRoles,
  rulesProblem,
  type PluginDeclaration,
} from "./roles";
import { PASSWORD_CHANGE_PER_ACCOUNT, SIGN_IN_PER_ACCOUNT, accountLimiter, type AccountRule } from "./account-limit";
import { logEventOf } from "./log-events";
import { account, betterAuthTables, pluginSubject, role, session, user, userRole } from "./schema";

/** Where Better Auth serves its endpoints, on the API's origin. */
export const AUTH_BASE_PATH = "/api/auth";

/** Shortest password accepted, for every account. */
export const MIN_PASSWORD_LENGTH = 12;

/** Longest password accepted, for every account. */
export const MAX_PASSWORD_LENGTH = 128;

/** Lock that makes the creation of the first administrator happen once. */
const FIRST_ADMIN_LOCK = 734812908;

export interface BetterAuthBackendOptions {
  readonly databaseUrl: string;
  /**
   * Secret that signs cookies and encrypts what Better Auth stores: at least 32 random characters,
   * the same on every instance of the host. Changing it signs everybody out.
   */
  readonly secret: string;
  /**
   * Public URL of the API, as browsers reach it (`https://api.example.com`). Its origin is trusted,
   * and an `https:` URL makes every cookie `Secure`, named `__Host-ntplatform.<name>`.
   */
  readonly baseURL: string;
  /** Origins allowed to use the session cookie: the dashboard's, as `CORS_ORIGINS` lists them. */
  readonly trustedOrigins: readonly OriginMatcher[];
  /**
   * `SameSite` of the session cookie. `lax` (the default) when the dashboard and the API share a
   * site (`app.example.com`, `api.example.com`); `none` when they do not, which needs an `https:`
   * `baseURL`.
   */
  readonly sameSite?: "lax" | "strict" | "none";
  /** Lets anyone create an account at `/api/auth/sign-up/email`. Off by default: operators create accounts. */
  readonly allowSignUp?: boolean;
  /** How long a session lasts without use, in seconds. Defaults to 7 days. */
  readonly sessionExpiresIn?: number;
  /** How often using a session pushes its expiry back, in seconds. Defaults to a day. */
  readonly sessionUpdateAge?: number;
  /**
   * How the backend tells clients apart, for the rate limiter: see {@link ClientAddressOptions}.
   * Behind a reverse proxy, list it in `trustedProxies`: otherwise every client counts as the proxy.
   */
  readonly clientAddress: ClientAddressOptions;
  /**
   * Limits sign-in attempts and other requests per client address and path (Better Auth's rules,
   * such as 3 sign-ins every 10 seconds), counted in the database so that replicas share them.
   * On by default. A request whose client address cannot be known is then refused.
   */
  readonly rateLimit?: boolean;
  /**
   * How long the rules of a user's roles are kept in memory, in seconds. This instance forgets them
   * at once when it changes a role; a change made elsewhere (another replica, a CLI run) shows
   * within this delay. Defaults to 5; 0 reads them on every request.
   */
  readonly rolesCacheSeconds?: number;
  /** Connections of the backend's pool. Defaults to 5. */
  readonly maxConnections?: number;
  /** Where Better Auth's own messages go: a level and an event, never their text (it may echo a request). */
  readonly log?: (level: "info" | "warn" | "error", event: string) => void;
}

/** A role as the backend stores it. */
export interface StoredRole {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly rules: readonly PlatformRule[];
  /** The plugin that declared it, or null. */
  readonly pluginId: string | null;
}

/** Outcome of {@link BetterAuthBackend.syncPluginRoles}. */
export interface RoleSync {
  /** Roles created now, as `<plugin id>:<role id>`. */
  readonly created: readonly string[];
  /** Existing roles the sync rewrote because the plugin's code declares them differently. */
  readonly updated: readonly string[];
  /** Declared roles that were not stored, and why. */
  readonly refused: readonly { readonly id: string; readonly reason: string }[];
  /** Stored plugin roles that no registered plugin declares validly: they now grant nothing. */
  readonly retired: readonly string[];
}

/** A failure an operator can fix: the CLI prints its message. */
export class AuthAdminError extends Error {
  constructor(
    readonly code: "ADMIN_EXISTS" | "USER_EXISTS" | "UNKNOWN_USER" | "UNKNOWN_ROLE" | "INVALID_INPUT",
    message: string
  ) {
    super(message);
    this.name = "AuthAdminError";
  }
}

const anonymous: RequestCaller = { ability: createPlatformAbility(), principal: undefined };

export type BetterAuthBackend = Awaited<ReturnType<typeof createBetterAuthBackend>>;

/** Most users whose role rules are kept in memory at once. */
const ROLES_CACHE_MAX_ENTRIES = 10_000;

/** What Better Auth answers for a session, as far as `usable` reads it. */
interface SessionAnswer {
  readonly user: { readonly disabledAt?: Date | string | null; readonly credentialVersion?: number | null };
  readonly session: { readonly credentialVersion?: number | null };
}

const isSessionAnswer = (value: unknown): value is SessionAnswer =>
  typeof value === "object" &&
  value !== null &&
  "user" in value &&
  typeof value.user === "object" &&
  value.user !== null &&
  "session" in value &&
  typeof value.session === "object" &&
  value.session !== null;

/**
 * Whether a session found by Better Auth may act: not when its account is disabled, nor when it was
 * created under an older credential version (before a new password, a revocation or a disable).
 * Those delete the sessions, but a sign-in checked just before may insert one just after.
 */
const usable = (found: SessionAnswer): boolean =>
  !found.user.disabledAt && (found.session.credentialVersion ?? 0) === (found.user.credentialVersion ?? 0);

/** Better Auth's routes the backend closes (404): see `disabledPaths` below. */
export const DISABLED_PATHS = [
  "/update-user",
  "/change-email",
  "/delete-user",
  "/request-password-reset",
  "/forget-password",
  "/reset-password",
  "/verify-email",
  "/send-verification-email",
];

/** Better Auth's cookies, named `__Host-ntplatform.<name>` over HTTPS. */
const hostOnlyCookies = Object.fromEntries(
  ["session_token", "session_data", "account_data", "dont_remember", "oauth_state"].map(name => [
    name,
    { name: `__Host-ntplatform.${name}` },
  ])
);

/** An origin with nothing after it but an optional `/`: no path, query, fragment or credentials. */
const isBareOrigin = (url: URL): boolean =>
  url.pathname === "/" && url.search === "" && url.hash === "" && url.username === "" && url.password === "";

/** Creates the backend. Run `migrateAuth` before, so that its tables exist. */
export function createBetterAuthBackend(options: BetterAuthBackendOptions) {
  const baseURL = new URL(options.baseURL);
  if (!["http:", "https:"].includes(baseURL.protocol) || !isBareOrigin(baseURL)) {
    throw new Error("The Better Auth base URL must be an HTTP origin without a path");
  }
  const secure = baseURL.protocol === "https:";
  const sameSite = options.sameSite ?? "lax";
  if (sameSite === "none" && !secure) throw new Error("SameSite=None cookies need an https base URL");
  if (options.secret.length < 32) throw new Error("The Better Auth secret must be at least 32 characters");
  const log = options.log ?? (() => {});
  const rateLimited = options.rateLimit ?? true;
  const { clientAddress } = options;
  const proxies = clientAddress.trustedProxies === "none" ? undefined : trustedProxyList(clientAddress.trustedProxies);
  const trusted: readonly OriginMatcher[] = [baseURL.origin, ...options.trustedOrigins];
  const { client, db } = createDatabase(options.databaseUrl, { max: options.maxConnections ?? 5 });

  const auth = betterAuth({
    appName: "NTPlatform",
    baseURL: baseURL.origin,
    basePath: AUTH_BASE_PATH,
    secret: options.secret,
    database: drizzleAdapter(db, { provider: "pg", schema: betterAuthTables }),
    // Routes this backend does not offer: an account's email, name and existence change through
    // the operators' commands, and nothing sends mail yet (a reset or a verification would have no
    // way to reach anybody). A signed-in user still changes their own password (`/change-password`).
    disabledPaths: DISABLED_PATHS,
    emailAndPassword: {
      enabled: true,
      disableSignUp: !(options.allowSignUp ?? false),
      minPasswordLength: MIN_PASSWORD_LENGTH,
      maxPasswordLength: MAX_PASSWORD_LENGTH,
    },
    hooks: {
      // A user who changes their password signs every other device out, whatever the client asks:
      // whoever learned the old password loses the sessions it opened. Better Auth checks the
      // current password and the length policy itself; its origin check and the rate limiter
      // (3 attempts every 10 seconds) cover this route as they cover the sign-in.
      before: createAuthMiddleware(async context => {
        if (context.path !== "/change-password") return undefined;
        return { context: { body: { ...context.body, revokeOtherSessions: true } } };
      }),
      // `get-session` answers null for a session the platform API would refuse (see `usable`), so
      // that the dashboard never takes a disabled account for a signed-in one.
      after: createAuthMiddleware(async context => {
        const returned: unknown = context.context.returned;
        if (context.path === "/change-password") {
          // Changed: every session opened before ends, even one whose sign-in, checked against the
          // old password, inserts it later. The session Better Auth just created stays valid.
          const changed = returned as { readonly token?: unknown; readonly user?: { readonly id?: unknown } } | null;
          const userId = changed?.user?.id;
          if (typeof userId === "string") {
            await bumpCredentials(userId, typeof changed?.token === "string" ? changed.token : undefined);
          }
          return undefined;
        }
        if (context.path !== "/get-session") return undefined;
        if (!isSessionAnswer(returned) || usable(returned)) return undefined;
        return context.json(null);
      }),
    },
    // Read with every session: a session is only usable while its account is (see `usable`).
    user: {
      additionalFields: {
        disabledAt: { type: "date", required: false, input: false },
        credentialVersion: { type: "number", required: false, input: false, defaultValue: 0 },
      },
    },
    session: {
      expiresIn: options.sessionExpiresIn ?? 60 * 60 * 24 * 7,
      updateAge: options.sessionUpdateAge ?? 60 * 60 * 24,
      // Every request reads the session from the database: a sign-out or a revoked session ends
      // access at once, not when a signed copy of it expires.
      cookieCache: { enabled: false },
      additionalFields: {
        credentialVersion: { type: "number", required: false, input: false, defaultValue: 0 },
      },
    },
    // Better Auth checks `Origin` on its own state-changing endpoints against this list (and the
    // base URL). Only the request's own origin is returned, once matched against the patterns.
    trustedOrigins: request => {
      const origin = request && requestOrigin(request);
      return origin !== undefined && isAllowedOrigin(origin, trusted) ? [origin] : [];
    },
    advanced: {
      // Better Auth turns both checks off when NODE_ENV is `test`, which the playground host
      // accepts: they stay on whatever the environment.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
      cookiePrefix: "ntplatform",
      // Over HTTPS, `__Host-` names: the browser keeps such a cookie only when it is Secure, has
      // `Path=/` and no `Domain`, so no other subdomain can set or shadow the session. Better Auth
      // would add `__Secure-` itself; the names are given whole instead.
      useSecureCookies: false,
      ...(secure ? { cookies: hostOnlyCookies } : {}),
      defaultCookieAttributes: { httpOnly: true, sameSite, secure, path: "/" },
    },
    // Counted per address in the database. Better Auth reads the address from a header only: the
    // backend resolves it and sets that header itself (see `routes`).
    rateLimit: { enabled: rateLimited, storage: "database" },
    telemetry: { enabled: false },
    // A disabled account signs in no more: its password may be right, its session is refused
    // (401 FAILED_TO_CREATE_SESSION, the answer of any refused session).
    databaseHooks: {
      session: {
        create: {
          // The session carries the account's credential version: a later bump refuses it.
          before: async created => {
            const owner = await accountStateOf(created.userId);
            if (!owner || owner.disabledAt) return false;
            return { data: { ...created, credentialVersion: owner.credentialVersion } };
          },
          // The check above and the insert are not one transaction: an operator may disable the
          // account, or its credentials change, in between. Checked again once the session exists,
          // which then goes.
          after: async created => {
            const owner = await accountStateOf(created.userId);
            const version = (created as { readonly credentialVersion?: unknown }).credentialVersion;
            if (!owner || owner.disabledAt || owner.credentialVersion !== version) {
              await db.delete(session).where(eq(session.id, created.id));
            }
          },
        },
      },
    },
    logger: {
      level: "info",
      log: (level, message) => {
        const known = logEventOf(level === "debug" ? "info" : level, message);
        if (known) log(known.level, known.event);
      },
    },
  });

  /**
   * Rules of each user's roles, kept a few seconds: a request with a cookie then costs the session
   * lookup alone. This instance forgets them whenever it changes a role; another replica's change
   * shows within `rolesCacheSeconds`.
   */
  const rolesCache = new Map<string, { readonly rules: readonly PlatformRule[]; readonly expiresAt: number }>();
  const rolesTtlMs = Math.max(0, options.rolesCacheSeconds ?? 5) * 1000;

  const limiter = accountLimiter(db);

  /** Which account a request tries, and its limit: an email's sign-in, a user's password change. */
  const accountKeyOf = async (request: Request): Promise<{ key: string; rule: AccountRule } | undefined> => {
    if (request.method !== "POST") return undefined;
    const path = new URL(request.url).pathname;
    if (path === `${AUTH_BASE_PATH}/sign-in/email`) {
      const body: unknown = await request
        .clone()
        .json()
        .catch(() => undefined);
      const email = typeof body === "object" && body !== null ? (body as { email?: unknown }).email : undefined;
      return typeof email === "string" && email.trim() !== ""
        ? { key: `sign-in:${email.trim().toLowerCase()}`, rule: SIGN_IN_PER_ACCOUNT }
        : undefined;
    }
    if (path === `${AUTH_BASE_PATH}/change-password`) {
      const found = await auth.api.getSession({
        headers: request.headers,
        query: { disableRefresh: true, disableCookieCache: true },
      });
      return found ? { key: `change-password:${found.user.id}`, rule: PASSWORD_CHANGE_PER_ACCOUNT } : undefined;
    }
    return undefined;
  };

  /** Rules of every role `userId` holds. */
  const rulesOf = async (userId: string): Promise<readonly PlatformRule[]> => {
    const now = Date.now();
    const cached = rolesCache.get(userId);
    if (cached && cached.expiresAt > now) return cached.rules;
    const rules = await rulesFromDatabase(userId);
    if (rolesTtlMs > 0) {
      // Bounded: past the limit, the expired entries go, then everything if that was not enough.
      if (rolesCache.size >= ROLES_CACHE_MAX_ENTRIES) {
        for (const [key, entry] of rolesCache) if (entry.expiresAt <= now) rolesCache.delete(key);
        if (rolesCache.size >= ROLES_CACHE_MAX_ENTRIES) rolesCache.clear();
      }
      rolesCache.set(userId, { rules, expiresAt: now + rolesTtlMs });
    }
    return rules;
  };

  const rulesFromDatabase = async (userId: string): Promise<readonly PlatformRule[]> => {
    const held = await db
      .select({ id: role.id, rules: role.rules, pluginId: role.pluginId })
      .from(userRole)
      .innerJoin(role, eq(role.id, userRole.roleId))
      .where(eq(userRole.userId, userId));
    return rulesOfRoles(held);
  };

  const callerOf = async (request: Request): Promise<RequestCaller> => {
    if (!request.headers.has("cookie") || !cookiesUsable(request, trusted)) return anonymous;
    // The platform API never refreshes the session: a refreshed session needs a new cookie, which
    // only Better Auth's own answers carry (the dashboard calls `/api/auth/get-session`).
    const found = await auth.api.getSession({
      headers: request.headers,
      query: { disableRefresh: true, disableCookieCache: true },
    });
    if (!found || !usable(found)) return anonymous;
    const { id, name, email } = found.user;
    const principal: Principal = { id, displayName: name.trim() || email, email };
    return { ability: createPlatformAbility(await rulesOf(id)), principal };
  };

  /** Whether the account is disabled, and its credential version; undefined when it is gone. */
  const accountStateOf = async (userId: string) => {
    const [owner] = await db
      .select({ disabledAt: user.disabledAt, credentialVersion: user.credentialVersion })
      .from(user)
      .where(eq(user.id, userId));
    return owner;
  };

  /**
   * Ends every session of an account, now and in the race: the version bump refuses a session
   * whose insert lands after the delete. `keep` names a session to carry the new version instead.
   */
  const bumpCredentials = async (
    userId: string,
    keep?: string,
    executor: Pick<Database, "update" | "delete"> = db
  ): Promise<number> => {
    const [bumped] = await executor
      .update(user)
      .set({ credentialVersion: sql`${user.credentialVersion} + 1` })
      .where(eq(user.id, userId))
      .returning({ credentialVersion: user.credentialVersion });
    const version = bumped?.credentialVersion ?? 0;
    if (keep !== undefined) {
      await executor
        .update(session)
        .set({ credentialVersion: version })
        .where(and(eq(session.userId, userId), eq(session.token, keep)));
    }
    const ended = await executor
      .delete(session)
      .where(and(eq(session.userId, userId), keep === undefined ? undefined : ne(session.token, keep)))
      .returning({ id: session.id });
    return ended.length;
  };

  /** The role, or `UNKNOWN_ROLE`. */
  const roleOrFail = async (id: string) => {
    const [found] = await db.select({ id: role.id }).from(role).where(eq(role.id, id));
    if (!found) throw new AuthAdminError("UNKNOWN_ROLE", `There is no role "${id}"`);
    return found;
  };

  const userIdOf = async (email: string): Promise<string> => {
    const [found] = await db.select({ id: user.id }).from(user).where(eq(user.email, email.trim().toLowerCase()));
    if (!found) throw new AuthAdminError("UNKNOWN_USER", `There is no user with the email ${email}`);
    return found.id;
  };

  /**
   * Creates an account as Better Auth's own sign-up does (the user, then a `credential` account
   * holding the password's hash), in the caller's transaction, so a failure leaves no account behind.
   */
  const createAccount = async (
    input: { readonly email: string; readonly name: string; readonly password: string },
    executor: Pick<Database, "insert" | "select">
  ): Promise<string> => {
    const email = input.email.trim().toLowerCase();
    const name = input.name.trim();
    if (!/^[^\s@]+@[^\s@]+$/.test(email)) throw new AuthAdminError("INVALID_INPUT", "The email address is invalid");
    if (name === "") throw new AuthAdminError("INVALID_INPUT", "The name is empty");
    if (input.password.length < MIN_PASSWORD_LENGTH || input.password.length > MAX_PASSWORD_LENGTH) {
      throw new AuthAdminError(
        "INVALID_INPUT",
        `The password needs ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters`
      );
    }
    const [existing] = await executor.select({ id: user.id }).from(user).where(eq(user.email, email));
    if (existing) throw new AuthAdminError("USER_EXISTS", `A user with the email ${email} already exists`);
    const context = await auth.$context;
    const idOf = (model: "user" | "account") => context.generateId({ model }) || crypto.randomUUID();
    const userId = idOf("user");
    const password = await context.password.hash(input.password);
    await executor.insert(user).values({ id: userId, email, name, emailVerified: false });
    await executor.insert(account).values({
      id: idOf("account"),
      userId,
      providerId: "credential",
      accountId: userId,
      password,
    });
    return userId;
  };

  /** The owner of each subject, as `plugin_subject` records them: read at start and at each sync. */
  const subjectOwners = new Map<string, string>();
  const loadSubjectOwners = async (): Promise<void> => {
    const rows = await db
      .select({ subject: pluginSubject.subject, pluginId: pluginSubject.pluginId })
      .from(pluginSubject);
    subjectOwners.clear();
    for (const { subject, pluginId } of rows) subjectOwners.set(subject, pluginId);
  };

  /** Creates the platform's administrator role if it is missing, and resets its rules. */
  const ensurePlatformRoles = async (): Promise<void> => {
    const { id, name, description, rules } = PLATFORM_ADMIN_ROLE;
    await db
      .insert(role)
      .values({ id, name, description, rules })
      .onConflictDoUpdate({ target: role.id, set: { name, description, rules, pluginId: null } });
  };

  return {
    /** The Better Auth instance, for what this module does not cover. */
    auth,
    db: db as Database,
    /** The `RequestAbilities` the HTTP layer needs. */
    abilities: Layer.succeed(RequestAbilities, {
      forRequest: request => Effect.promise(() => callerOf(request)),
    }),
    /** The routes the host mounts: Better Auth's endpoints, errors as problem documents. */
    routes: [
      {
        path: `${AUTH_BASE_PATH}/*`,
        handle: async (request, { requestId, socketAddress }) => {
          const address = resolveClientAddress(request, socketAddress, clientAddress, proxies);
          if (address === undefined && rateLimited) {
            // Without an address every client would share one counter: one stranger's failed
            // sign-ins would lock everybody out, or rotating headers would never be counted.
            log("error", "auth.rate_limit.no_ip");
            return problemResponse(503, "CLIENT_ADDRESS_UNKNOWN", requestId);
          }
          const headers = new Headers(request.headers);
          headers.delete(CLIENT_ADDRESS_HEADER);
          if (address !== undefined) headers.set(CLIENT_ADDRESS_HEADER, address);
          const forwarded = new Request(request, { headers });
          // Per account too, when limits apply: a success clears the account's count.
          const attempt = rateLimited ? await accountKeyOf(forwarded) : undefined;
          if (attempt && !(await limiter.consume(attempt.key, attempt.rule))) {
            log("warn", "auth.rate_limit.account");
            return problemResponse(429, "TOO_MANY_REQUESTS", requestId);
          }
          const response = await auth.handler(forwarded);
          if (attempt && response.ok) await limiter.reset(attempt.key);
          return withProblemErrors(response, requestId);
        },
      },
    ] satisfies readonly HostRoute[],

    ensurePlatformRoles,

    /** Reads which plugin owns each subject, for `subjectOwnerOf`: run it before the plugins load. */
    loadSubjectOwners,

    /**
     * The plugin recorded as the owner of `subject`, or `undefined`: what the host's plugin manager
     * asks (`subjectOwner`) before it lets a plugin claim a subject.
     */
    subjectOwnerOf: (subject: string): string | undefined => subjectOwners.get(subject),

    /**
     * Stores the roles plugins declare, as `<plugin id>:<role id>`, from the plugin's code: a role
     * that is missing is created, an existing one gets the declared name, description and rules
     * again, whoever changed them. The plugin owns its roles: operators assign and revoke them
     * (`grantRole`, `revokeRole`), and define roles of their own (`defineRole`, kebab-case ids) to
     * grant something else; `defineRole` refuses a plugin's id. A declared role that would grant
     * more than its plugin's own subjects is refused, and a stored plugin role that no registered
     * plugin declares validly any more keeps its holders and grants nothing. Pass every registered
     * plugin's declarations: a plugin left out counts as removed.
     */
    async syncPluginRoles(
      declarations: ReadonlyMap<string, PluginDeclaration>,
      contested: ReadonlySet<string> = new Set()
    ): Promise<RoleSync> {
      const refused: { id: string; reason: string }[] = [];
      const rows: (typeof role.$inferInsert)[] = [];
      // Who owns each subject: the record first, then the first claimant of an unrecorded one
      // (recorded now). A contested subject without a record belongs to nobody.
      await loadSubjectOwners();
      const blocked = new Map<string, Map<string, string>>();
      const claimed: { subject: string; pluginId: string }[] = [];
      for (const [pluginId, { subjects }] of declarations) {
        for (const subject of subjects) {
          const owner = subjectOwners.get(subject);
          const reason =
            owner !== undefined && owner !== pluginId
              ? `"${subject}" belongs to "${owner}"`
              : owner === undefined && contested.has(subject)
                ? `"${subject}" is claimed by several plugins`
                : undefined;
          if (reason !== undefined) blocked.set(pluginId, (blocked.get(pluginId) ?? new Map()).set(subject, reason));
          else if (owner === undefined) claimed.push({ subject, pluginId });
        }
      }
      for (const [pluginId, { subjects, roles }] of declarations) {
        for (const declared of roles) {
          const id = pluginRoleId(pluginId, declared.id);
          const named = new Set(
            (declared.rules as readonly { readonly subject?: unknown }[]).flatMap(rule =>
              typeof rule.subject === "string" ? [rule.subject] : Array.isArray(rule.subject) ? rule.subject : []
            )
          );
          const blockedSubject = [...named].find(subject => blocked.get(pluginId)?.has(subject));
          const reason =
            blockedSubject === undefined
              ? pluginRoleProblem(pluginId, subjects, declared)
              : blocked.get(pluginId)?.get(blockedSubject);
          if (reason !== undefined) refused.push({ id, reason });
          else {
            // Checked just above by `pluginRoleProblem`.
            const rules = declared.rules as readonly PlatformRule[];
            rows.push({ id, name: declared.name, description: declared.description ?? null, rules, pluginId });
          }
        }
      }
      const kept = rows.map(row => row.id);
      return await db.transaction(async tx => {
        if (claimed.length > 0) {
          // The first claimant wins; another host recording the same subject meanwhile keeps its own.
          await tx.insert(pluginSubject).values(claimed).onConflictDoNothing();
        }
        const before = new Set((await tx.select({ id: role.id }).from(role)).map(row => row.id));
        // One statement: each row's conflict takes that row's values (`excluded`), and only a row
        // that differs is written (and returned): jsonb compares the rules by value.
        const written =
          rows.length === 0
            ? []
            : await tx
                .insert(role)
                .values(rows)
                .onConflictDoUpdate({
                  target: role.id,
                  set: {
                    name: sql`excluded.name`,
                    description: sql`excluded.description`,
                    rules: sql`excluded.rules`,
                    pluginId: sql`excluded.plugin_id`,
                  },
                  setWhere: sql`(${role.name}, ${role.description}, ${role.rules}, ${role.pluginId})
                    is distinct from (excluded.name, excluded.description, excluded.rules, excluded.plugin_id)`,
                })
                .returning({ id: role.id });
        const changed = written.map(row => row.id).toSorted();
        // A plugin's role that no plugin declares validly any more grants nothing until it does again:
        // its plugin was removed (another one may claim its subjects), or its rules no longer pass.
        const retired = await tx
          .update(role)
          .set({ rules: [] })
          .where(
            and(
              isNotNull(role.pluginId),
              kept.length ? notInArray(role.id, kept) : undefined,
              sql`${role.rules} <> '[]'::jsonb`
            )
          )
          .returning({ id: role.id });
        rolesCache.clear();
        for (const { subject, pluginId } of await tx.select().from(pluginSubject)) subjectOwners.set(subject, pluginId);
        return {
          created: changed.filter(id => !before.has(id)),
          updated: changed.filter(id => before.has(id)),
          refused,
          retired: retired.map(row => row.id).toSorted(),
        };
      });
    },

    /** Every stored role, by id. */
    async listRoles(): Promise<readonly StoredRole[]> {
      const rows = await db
        .select({
          id: role.id,
          name: role.name,
          description: role.description,
          rules: role.rules,
          pluginId: role.pluginId,
        })
        .from(role)
        .orderBy(role.id);
      return rows;
    },

    /** Creates or replaces a role of the operators. A plugin's role keeps its plugin. */
    async defineRole(input: {
      readonly id: string;
      readonly name: string;
      readonly description?: string;
      readonly rules: unknown;
    }): Promise<void> {
      if (!isOperatorRoleId(input.id)) {
        throw new AuthAdminError("INVALID_INPUT", "A role id is kebab-case; `plugin:role` ids belong to plugins");
      }
      if (input.id === PLATFORM_ADMIN_ROLE.id) {
        throw new AuthAdminError("INVALID_INPUT", `The role "${PLATFORM_ADMIN_ROLE.id}" belongs to the platform`);
      }
      const problem = rulesProblem(input.rules);
      if (problem !== undefined) throw new AuthAdminError("INVALID_INPUT", problem);
      const rules = input.rules as readonly PlatformRule[];
      const description = input.description ?? null;
      await db
        .insert(role)
        .values({ id: input.id, name: input.name, description, rules })
        .onConflictDoUpdate({ target: role.id, set: { name: input.name, description, rules } });
      rolesCache.clear();
    },

    /** Disables an account: it cannot sign in any more, and its sessions end now. */
    async disableUser(email: string): Promise<void> {
      const userId = await userIdOf(email);
      await db.transaction(async tx => {
        await tx.update(user).set({ disabledAt: new Date() }).where(eq(user.id, userId));
        await bumpCredentials(userId, undefined, tx);
      });
    },

    /** Lets a disabled account sign in again. */
    async enableUser(email: string): Promise<void> {
      const userId = await userIdOf(email);
      await db.update(user).set({ disabledAt: null }).where(eq(user.id, userId));
    },

    /** Ends every session of an account, on every device; resolves with how many ended. */
    async revokeSessions(email: string): Promise<number> {
      const userId = await userIdOf(email);
      return await db.transaction(tx => bumpCredentials(userId, undefined, tx));
    },

    /** Sets an account's password, and ends its sessions: whoever knew the old one is signed out. */
    async setPassword(email: string, password: string): Promise<void> {
      if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
        throw new AuthAdminError(
          "INVALID_INPUT",
          `The password needs ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters`
        );
      }
      const userId = await userIdOf(email);
      const context = await auth.$context;
      const hash = await context.password.hash(password);
      await db.transaction(async tx => {
        const updated = await tx
          .update(account)
          .set({ password: hash })
          .where(and(eq(account.userId, userId), eq(account.providerId, "credential")))
          .returning({ id: account.id });
        if (updated.length === 0) {
          const id = context.generateId({ model: "account" }) || crypto.randomUUID();
          await tx.insert(account).values({ id, userId, providerId: "credential", accountId: userId, password: hash });
        }
        await bumpCredentials(userId, undefined, tx);
      });
    },

    /** Gives a role to the user with this email. Giving it again changes nothing. */
    async grantRole(email: string, roleId: string): Promise<void> {
      const userId = await userIdOf(email);
      await roleOrFail(roleId);
      await db.insert(userRole).values({ userId, roleId }).onConflictDoNothing();
      rolesCache.delete(userId);
    },

    /** Takes a role away. */
    async revokeRole(email: string, roleId: string): Promise<void> {
      const userId = await userIdOf(email);
      await db.delete(userRole).where(and(eq(userRole.userId, userId), eq(userRole.roleId, roleId)));
      rolesCache.delete(userId);
    },

    /** The ids of the roles a user holds. */
    async rolesOfUser(email: string): Promise<readonly string[]> {
      const userId = await userIdOf(email);
      const rows = await db.select({ id: userRole.roleId }).from(userRole).where(eq(userRole.userId, userId));
      return rows.map(row => row.id).toSorted();
    },

    /** Creates an account with an email and a password. It holds no role. */
    async createUser(input: {
      readonly email: string;
      readonly name: string;
      readonly password: string;
    }): Promise<string> {
      return await db.transaction(tx => createAccount(input, tx));
    },

    /**
     * Creates the first administrator: an account holding the platform's administrator role, in one
     * transaction. It fails with `ADMIN_EXISTS` while somebody holds the role, whoever runs it; once
     * nobody does (the role revoked from everyone, the accounts deleted), it works again, so that an
     * operator locked out can recover. There is no default account, and no default password.
     */
    async createFirstAdmin(input: {
      readonly email: string;
      readonly name: string;
      readonly password: string;
    }): Promise<string> {
      await ensurePlatformRoles();
      // One bootstrap at a time: the second one waits, then sees the first administrator.
      return await db.transaction(async tx => {
        await tx.execute(sql`select pg_advisory_xact_lock(${FIRST_ADMIN_LOCK})`);
        const [existing] = await tx
          .select({ userId: userRole.userId })
          .from(userRole)
          .where(eq(userRole.roleId, PLATFORM_ADMIN_ROLE.id))
          .limit(1);
        if (existing) throw new AuthAdminError("ADMIN_EXISTS", "An administrator already exists");
        // In the same transaction: a failure (or a crash) leaves no account without the role.
        const userId = await createAccount(input, tx);
        await tx.insert(userRole).values({ userId, roleId: PLATFORM_ADMIN_ROLE.id });
        return userId;
      });
    },

    /** Closes the backend's pool. */
    async close(): Promise<void> {
      await client.end({ timeout: 5 });
    },
  };
}
