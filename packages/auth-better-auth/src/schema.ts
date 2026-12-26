/**
 * Tables of the Better Auth backend, in the host's own schema `ntplatform_auth`: Better Auth's
 * core tables (users, sessions, accounts, verifications), then the platform's roles and who holds
 * them. Plugins own `plugin_<id>` schemas and never see these tables.
 *
 * The property names are Better Auth's field names: its Drizzle adapter maps them onto columns.
 *
 * @module
 */
import { sql } from "drizzle-orm";
import { bigint, boolean, index, integer, jsonb, pgSchema, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import type { PlatformRule } from "@neotamia/ntplatform-sdk/abilities";

/** Postgres schema of the authentication tables. */
export const AUTH_SCHEMA = "ntplatform_auth";

export const authSchema = pgSchema(AUTH_SCHEMA);

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

export const user = authSchema.table("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  /** When an operator disabled the account: it cannot sign in, and its sessions were revoked. */
  disabledAt: timestamp("disabled_at", { withTimezone: true }),
  /**
   * Bumped by every change that must end the account's sessions (a new password, a revocation, a
   * disable): a session carries the version it was created under, and is refused once it differs.
   */
  credentialVersion: integer("credential_version").notNull().default(0),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const session = authSchema.table(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    /** The account's `credentialVersion` when the session was created. */
    credentialVersion: integer("credential_version").notNull().default(0),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  table => [index("session_user_id_idx").on(table.userId)]
);

export const account = authSchema.table(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [index("account_user_id_idx").on(table.userId)]
);

export const verification = authSchema.table(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  table => [index("verification_identifier_idx").on(table.identifier)]
);

/**
 * Better Auth's rate limiter: one counter per client address and path, shared by every instance of
 * the host (a memory counter would let each replica allow its own quota).
 */
export const rateLimit = authSchema.table("rate_limit", {
  id: text("id").primaryKey(),
  key: text("key").notNull().unique(),
  count: integer("count").notNull(),
  /** Milliseconds since the epoch, as Better Auth writes it. */
  lastRequest: bigint("last_request", { mode: "number" }).notNull(),
});

/**
 * Attempts per account (an email's sign-ins, a user's password changes) in a fixed window, next to
 * Better Auth's counters per address. A table of its own: Better Auth prunes its rows after its
 * longest window (a minute), shorter than these.
 */
export const accountLimit = authSchema.table("account_limit", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
});

/**
 * A role: rules that grant (or deny) actions on the platform's subjects. A role a plugin declares
 * is stored as `<plugin id>:<role id>`, with `pluginId` set, and its plugin's code owns it: each
 * sync writes its name, description and rules again, and empties the rules of one no plugin
 * declares any more. Operators assign such roles; to grant something else, they define roles of
 * their own (kebab-case ids, `pluginId` null), which no sync touches.
 */
export const role = authSchema.table("role", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  rules: jsonb("rules")
    .$type<readonly PlatformRule[]>()
    .notNull()
    .default(sql`'[]'::jsonb`),
  /** The plugin that declared the role, or null for a role of the platform or of its operators. */
  pluginId: text("plugin_id"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Which plugin owns each authorization subject: the first one that declared it, recorded at a role
 * sync. A later plugin that claims the same subject is refused, whichever loads first.
 */
export const pluginSubject = authSchema.table("plugin_subject", {
  subject: text("subject").primaryKey(),
  pluginId: text("plugin_id").notNull(),
  createdAt: createdAt(),
});

/** Which user holds which role. */
export const userRole = authSchema.table(
  "user_role",
  {
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    roleId: text("role_id")
      .notNull()
      .references(() => role.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  table => [primaryKey({ columns: [table.userId, table.roleId] }), index("user_role_role_id_idx").on(table.roleId)]
);

/** The tables Better Auth's Drizzle adapter reads and writes. */
export const betterAuthTables = { user, session, account, verification, rateLimit };
