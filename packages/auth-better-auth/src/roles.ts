/**
 * Roles: named lists of `PlatformRule`s, stored in `ntplatform_auth.role` and held by users. The
 * ability of a user is built from the rules of every role they hold, so a plugin's subjects are
 * granted by the roles that name them.
 *
 * @module
 */
import { isPluginId, pluginAuthorizationProblem, type PluginRole } from "@neotamia/ntplatform-sdk";
import { everything, type PlatformRule } from "@neotamia/ntplatform-sdk/abilities";

/** The platform's administrator role: every action on every subject. Its rules are reset at each start. */
export const PLATFORM_ADMIN_ROLE = {
  id: "platform-admin",
  name: "Platform administrator",
  description: "Every action on every subject, plugins included.",
  rules: everything,
} as const;

/** A role id: kebab-case for the operators', `<plugin id>:<role id>` for a role a plugin declared. */
export const isRoleId = (id: string): boolean => {
  const parts = id.split(":");
  return parts.length <= 2 && parts.every(part => isPluginId(part));
};

/** An id the operators may give a role of their own: kebab-case, outside the plugins' namespace. */
export const isOperatorRoleId = (id: string): boolean => isPluginId(id);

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

/** What a plugin declares for authorization, as the host's plugin manager lists it. */
export interface PluginDeclaration {
  readonly subjects: readonly string[];
  readonly roles: readonly PluginRole[];
}

/**
 * Why a plugin may not offer this role, or `undefined` when it may: its rules must be rules CASL
 * reads, and name only the plugin's own subjects, and plugins only as `{ id: <its id> }` (the SDK's
 * `pluginAuthorizationProblem`, checked again here: the code that declares it may be anything).
 */
export function pluginRoleProblem(pluginId: string, subjects: readonly string[], role: PluginRole): string | undefined {
  return rulesProblem(role.rules) ?? pluginAuthorizationProblem(pluginId, subjects, [role]);
}

/** A held role, as the ability is built from it. */
export interface HeldRole {
  readonly id: string;
  readonly rules: readonly PlatformRule[];
  /** The plugin that declared it, or null for the platform's and the operators' roles. */
  readonly pluginId: string | null;
}

const byId = (left: HeldRole, right: HeldRole) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);

/**
 * Rules of a user who holds `roles`. CASL lets a later rule win, so the order decides who may deny:
 *
 * - `platform-admin` grants everything, whatever else the user holds: no role can restrict it;
 * - plugins' roles come first, their grants then their denials (a plugin's denial wins over every
 *   grant of its own roles, whatever they are called), then the operators' roles by id: an
 *   operator's denial overrides a plugin's grant, never the reverse.
 */
export function rulesOfRoles(roles: readonly HeldRole[]): readonly PlatformRule[] {
  if (roles.some(held => held.id === PLATFORM_ADMIN_ROLE.id)) return PLATFORM_ADMIN_ROLE.rules;
  const plugins = roles.filter(held => held.pluginId !== null).toSorted(byId);
  const operators = roles.filter(held => held.pluginId === null).toSorted(byId);
  // A plugin's denials come after its grants, whatever its roles are called: its subjects are its
  // own, so they never touch another plugin's rules.
  const pluginRules = plugins.flatMap(held => held.rules);
  return [
    ...pluginRules.filter(rule => rule.inverted !== true),
    ...pluginRules.filter(rule => rule.inverted === true),
    ...operators.flatMap(held => held.rules),
  ];
}
