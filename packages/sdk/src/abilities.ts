/**
 * Authorization vocabulary of the platform: what a caller may do (actions) to what (subjects), as
 * a CASL ability. The host, the dashboard and plugins share it.
 *
 * The vocabulary is open: a plugin adds its own subjects and actions by augmenting
 * {@link Subjects}, and the ability type picks them up everywhere.
 *
 * ```ts
 * declare module "@neotamia/ntplatform-sdk/abilities" {
 *   interface Subjects {
 *     Note: { readonly actions: "read" | "create"; readonly instance: Note };
 *   }
 * }
 * ```
 *
 * Use subject names that start with the plugin's own name (`Note` in the example plugin, not
 * `User`): two plugins that declare the same subject share its rules.
 *
 * @module
 */
import { createMongoAbility, subject, type ForcedSubject, type MongoAbility, type RawRuleOf } from "@casl/ability";

/** Fields of a plugin that rule conditions can match (`{ id: "example" }`). */
export interface PluginFields {
  readonly id: string;
  readonly name: string;
  readonly state: string;
}

/**
 * Each subject with its actions and the shape of its instances. `manage` (every action) and `all`
 * (every subject) are CASL's wildcards and are always available.
 */
export interface Subjects {
  Plugin: { readonly actions: "read" | "enable" | "disable"; readonly instance: PluginFields };
}

export type SubjectName = keyof Subjects & string;
export type ActionOf<Name extends SubjectName> = Subjects[Name]["actions"] | "manage";
/** An instance tagged with its subject name, so that rule conditions match against it. */
export type SubjectInstance<Name extends SubjectName> = Subjects[Name]["instance"] & ForcedSubject<Name>;

type AbilityTuples =
  { [Name in SubjectName]: [ActionOf<Name>, Name | SubjectInstance<Name>] }[SubjectName] | ["manage", "all"];

export type PlatformAbility = MongoAbility<AbilityTuples>;
export type PlatformRule = RawRuleOf<PlatformAbility>;

/** Builds an ability from rules, as the API sends them or as a role defines them. */
export const createPlatformAbility = (rules: readonly PlatformRule[] = []): PlatformAbility =>
  createMongoAbility<PlatformAbility>([...rules]);

/** Rules that grant every action on every subject. */
export const everything: readonly PlatformRule[] = [{ action: "manage", subject: "all" }];

/** Tags an instance with its subject name: `ability.can("create", instanceOf("Note", note))`. */
export const instanceOf = <Name extends SubjectName>(name: Name, fields: Subjects[Name]["instance"]) =>
  subject(name, { ...fields }) as SubjectInstance<Name>;

/** Tags a plugin status so that rule conditions match against it. */
export const pluginSubject = (fields: PluginFields): SubjectInstance<"Plugin"> => instanceOf("Plugin", fields);
