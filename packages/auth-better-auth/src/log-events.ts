/**
 * Better Auth's log lines, as fixed events. Its messages may echo a request (an origin, an email,
 * a URL): the host logs which event happened and at which level, never their text.
 *
 * @module
 */

export type LogLevel = "info" | "warn" | "error";

/** Known messages by their start, the most specific first. `null` drops a line that adds nothing. */
const known: readonly (readonly [prefix: string, event: string | null, level: LogLevel])[] = [
  ["Invalid origin", "auth.origin_refused", "warn"],
  // Follows each refused origin or URL, naming it: the event above already says it.
  ["If it's a valid URL", null, "info"],
  ["Invalid callbackURL", "auth.redirect_refused", "warn"],
  ["Invalid redirectURL", "auth.redirect_refused", "warn"],
  ["Invalid errorCallbackURL", "auth.redirect_refused", "warn"],
  ["Invalid newUserCallbackURL", "auth.redirect_refused", "warn"],
  ["Blocked cross-site navigation login attempt", "auth.csrf_refused", "warn"],
  ["Rate limiting could not determine a client IP", "auth.rate_limit.no_ip", "error"],
  ["Error pruning rate limit rows", "auth.rate_limit.prune_failed", "error"],
  ["Invalid password", "auth.sign_in.failed", "info"],
  ["User not found", "auth.sign_in.failed", "info"],
  ["Password not found", "auth.sign_in.failed", "info"],
  ["Sign-up attempt for existing email", "auth.sign_up.existing_email", "info"],
  ["Failed to create user", "auth.user.create_failed", "error"],
  // A session a hook refused: a disabled account's sign-in.
  ["Failed to create session", "auth.session.refused", "info"],
  ["[better-auth] Warning: your BETTER_AUTH_SECRET", "auth.secret.weak", "warn"],
  ["[better-auth] Warning: the current secret", "auth.secret.weak", "warn"],
  ["Failed to run background task", "auth.background_task.failed", "error"],
  ["INTERNAL_SERVER_ERROR", "auth.internal_error", "error"],
  ["onAPIError", "auth.internal_error", "error"],
];

/**
 * The event of one of Better Auth's log lines, or `undefined` for a line to drop. An unknown line
 * keeps its level, as `auth.better_auth`.
 */
export function logEventOf(level: LogLevel, message: string): { level: LogLevel; event: string } | undefined {
  const match = known.find(([prefix]) => message.startsWith(prefix));
  if (!match) return { level, event: "auth.better_auth" };
  const [, event, mapped] = match;
  return event === null ? undefined : { level: mapped, event };
}
