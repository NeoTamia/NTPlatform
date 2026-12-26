/**
 * Better Auth backend of NTPlatform: accounts with an email and a password, cookie sessions, and
 * roles turned into CASL abilities. A host that chooses it imports this module (dynamically, so
 * that a host that does not never loads Better Auth), runs `migrateAuth`, mounts `routes` and
 * provides `abilities` instead of the admin token.
 *
 * ```ts
 * await migrateAuth(databaseUrl);
 * const backend = createBetterAuthBackend({ databaseUrl, secret, baseURL, trustedOrigins });
 * await backend.ensurePlatformRoles();
 * ```
 *
 * The dashboard side is a Nuxt layer: `@neotamia/ntplatform-auth-better-auth/dashboard`.
 *
 * @module
 */
export {
  AUTH_BASE_PATH,
  AuthAdminError,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  createBetterAuthBackend,
  type BetterAuthBackend,
  type BetterAuthBackendOptions,
  type RoleSync,
  type StoredRole,
} from "./backend";
export { PASSWORD_CHANGE_PER_ACCOUNT, SIGN_IN_PER_ACCOUNT, accountLimiter, type AccountRule } from "./account-limit";
export {
  CLIENT_ADDRESS_HEADER,
  resolveClientAddress,
  trustedProxyList,
  type ClientAddressOptions,
  type TrustedProxies,
} from "./client-address";
export { cookiesUsable, isAllowedOrigin, requestOrigin, withProblemErrors, type OriginMatcher } from "./http";
export { AUTH_MIGRATIONS_FOLDER, AUTH_MIGRATIONS_LOCK, migrateAuth, type AuthMigrationOptions } from "./migrations";
export {
  PLATFORM_ADMIN_ROLE,
  isOperatorRoleId,
  isRoleId,
  pluginRoleId,
  pluginRoleProblem,
  ruleProblem,
  rulesOfRoles,
  rulesProblem,
  type HeldRole,
  type PluginDeclaration,
} from "./roles";
export { logEventOf, type LogLevel } from "./log-events";
export { AUTH_SCHEMA } from "./schema";
