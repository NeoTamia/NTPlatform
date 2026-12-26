/**
 * Roles: named lists of `PlatformRule`s, stored in `ntplatform_auth.role` and held by users. The
 * ability of a user is built from the rules of every role they hold, so a plugin's subjects are
 * granted by the roles that name them.
 *
 * @module
 */
import { isPluginId, type PluginRole } from "@neotamia/ntplatform-sdk";
import { everything, type PlatformRule } from "@neotamia/ntplatform-sdk/abilities";

/** The platform's administrator role: every action on every subject. Its rules are reset at each start. */
export const PLATFORM_ADMIN_ROLE = {
  id: "platform-admin",
  name: "Platform administrator",
  description: "Every action on every subject, plugins included.",
  rules: everything,
} as const;

/** A role id: kebab-case, or `<plugin id>:<role id>` for a role a plugin declared. */
export const isRoleId = (id: string): boolean => {
  const parts = id.split(":");
  return parts.length <= 2 && parts.every(part => isPluginId(part));
};

/** Id under which the role `role` of the plugin `pluginId` is stored. */
export const pluginRoleId = (pluginId: string, role: string): string => `${pluginId}:${role}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const names = (value: unknown): readonly string[] | undefined => {
  if (typeof value === "string" && value !== "") return [value];
  if (Array.isArray(value) && value.length > 0 && value.every(item => typeof item === "string" && item !== "")) {
    return value as string[];
  }
  return undefined;
};

/**
 * Why `rule` is not a rule CASL can read (actions and subjects as names, conditions as an object),
 * or `undefined` when it is. Which actions a subject has is the compiler's to check (`defineRoles`).
 */
export function ruleProblem(rule: unknown): string | undefined {
  if (!isRecord(rule)) return "a rule must be an object";
  const known = new Set(["action", "subject", "conditions", "fields", "inverted", "reason"]);
  const extra = Object.keys(rule).find(key => !known.has(key));
  if (extra !== undefined) return `a rule has no "${extra}"`;
  if (names(rule.action) === undefined) return "a rule needs one action or a list of them";
  const subjects = names(rule.subject);
  if (subjects === undefined) return "a rule needs one subject or a list of them";
  if (rule.conditions !== undefined && !isRecord(rule.conditions)) return "conditions must be an object";
  if (rule.conditions !== undefined && subjects.includes("all")) return "a rule on every subject takes no conditions";
  if (rule.fields !== undefined && names(rule.fields) === undefined) return "fields must be a name or a list of them";
  if (rule.inverted !== undefined && typeof rule.inverted !== "boolean") return "inverted must be a boolean";
  if (rule.reason !== undefined && typeof rule.reason !== "string") return "reason must be a string";
  return undefined;
}

/** Why `rules` are not a list of rules (see {@link ruleProblem}), or `undefined`. */
export function rulesProblem(rules: unknown): string | undefined {
  if (!Array.isArray(rules)) return "rules must be a list";
  for (const [index, rule] of rules.entries()) {
    const problem = ruleProblem(rule);
    if (problem !== undefined) return `rule ${index + 1}: ${problem}`;
  }
  return undefined;
}

/**
 * Why a plugin may not offer this role, or `undefined` when it may. A plugin's role grants its own
 * subjects: never every subject (`all`), and on plugins only the plugin itself (`{ id: <its id> }`),
 * so that assigning a plugin's default role never hands out the platform.
 */
export function pluginRoleProblem(pluginId: string, role: PluginRole): string | undefined {
  const problem = rulesProblem(role.rules);
  if (problem !== undefined) return problem;
  for (const [index, rule] of (role.rules as readonly Record<string, unknown>[]).entries()) {
    const subjects = names(rule.subject) ?? [];
    if (subjects.includes("all")) return `rule ${index + 1}: a plugin's role cannot grant every subject`;
    if (!subjects.includes("Plugin")) continue;
    const conditions = rule.conditions;
    const onItself = isRecord(conditions) && Object.keys(conditions).length === 1 && conditions.id === pluginId;
    if (!onItself) return `rule ${index + 1}: a plugin's role can only name its own plugin ({ id: "${pluginId}" })`;
  }
  return undefined;
}

/**
 * Rules of a user who holds `roles`, in role id order: CASL lets a later rule win, so a denial in
 * one role overrides a grant of a role whose id sorts before it. Prefer grants.
 */
export const rulesOfRoles = (roles: readonly { readonly id: string; readonly rules: readonly PlatformRule[] }[]) =>
  roles.toSorted((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)).flatMap(role => role.rules);
