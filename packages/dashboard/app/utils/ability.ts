import type { ForcedSubject, MongoAbility, RawRuleOf } from "@casl/ability";
import type { PluginStatus } from "./plugins";

// Front-end authorization with CASL. The subjects and actions mirror the admin API's (`Plugin`
// with `read`, `enable` and `disable`); the API stays the authority and answers 403 FORBIDDEN on a
// denial, the dashboard only hides or disables what would be denied.

export type AppAction = "read" | "enable" | "disable" | "manage";

export type AppSubject = "Plugin" | (PluginStatus & ForcedSubject<"Plugin">) | "all";

export type AppAbility = MongoAbility<[AppAction, AppSubject]>;

export type AppRule = RawRuleOf<AppAbility>;

/** Where the rules come from. Swapped through the `ntplatform:ability-source` runtime hook. */
export type AbilitySource = () => AppRule[] | Promise<AppRule[]>;

/**
 * Development-token playground source: everything is allowed. Authentication layers replace it
 * through `ntplatform:ability-source` with the signed-in user's rules.
 */
export const placeholderAbilitySource: AbilitySource = () => [{ action: "manage", subject: "all" }];

/** Reads a source's rules. A source that fails grants nothing rather than breaking the start. */
export async function loadAbilityRules(source: AbilitySource): Promise<AppRule[]> {
  try {
    return await source();
  } catch (error) {
    console.error("ntplatform: the ability source failed, no rights are granted", error);
    return [];
  }
}
