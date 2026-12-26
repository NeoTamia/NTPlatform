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
 * Declare the subjects a plugin adds in `definePlugin({ subjects })` too: the host refuses a second
 * plugin that claims one, and a plugin's roles may only grant its own subjects. Use names that
 * start with the plugin's own name (`Note` in the example plugin, not `User`).
 *
 * @module
 */
import {
  createMongoAbility,
  subject,
  type ForcedSubject,
  type MongoAbility,
  type MongoQuery,
  type RawRuleOf,
} from "@casl/ability";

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

/** Every action of every subject. */
export type AnyAction = { [Name in SubjectName]: ActionOf<Name> }[SubjectName];

type AbilityTuples =
  { [Name in SubjectName]: [ActionOf<Name>, Name | SubjectInstance<Name>] }[SubjectName] | [AnyAction, "all"];

export type PlatformAbility = MongoAbility<AbilityTuples>;

/** One value, or a non-empty list of them. */
type OneOrMore<T> = T | readonly [T, ...T[]];

/** Actions every subject has: the only ones a rule over different subjects can grant. */
export type CommonAction = { [Name in SubjectName]: (action: ActionOf<Name>) => void }[SubjectName] extends (
  action: infer Action
) => void
  ? Action
  : never;

interface RuleBase {
  /** A denial instead of a grant. Later rules win over earlier ones. */
  readonly inverted?: boolean;
  readonly fields?: OneOrMore<string>;
  /** Why the rule exists, for the `ForbiddenError` message. */
  readonly reason?: string;
}

/** A rule on one subject (named once or listed): its own actions, conditions on its own fields. */
type SubjectRule = {
  [Name in SubjectName]: RuleBase & {
    readonly action: OneOrMore<ActionOf<Name>>;
    readonly subject: OneOrMore<Name>;
    readonly conditions?: MongoQuery<Subjects[Name]["instance"]>;
  };
}[SubjectName];

/**
 * A rule on different subjects at once: only the actions they all have, and conditions that may
 * name the fields of any of them. Write one rule per subject for the others.
 */
interface SubjectsRule extends RuleBase {
  readonly action: OneOrMore<CommonAction>;
  readonly subject: readonly [SubjectName, SubjectName, ...SubjectName[]];
  readonly conditions?: MongoQuery<Subjects[SubjectName]["instance"]>;
}

/** A rule on every subject (`all`), with no conditions: no field is common to every subject. */
interface EverySubjectRule extends RuleBase {
  readonly action: OneOrMore<AnyAction>;
  readonly subject: "all";
}

/** A rule as a role defines it or the API sends it, checked against the subjects' fields. */
export type PlatformRule = SubjectRule | SubjectsRule | EverySubjectRule;

/** A role as a plugin declares it, its rules checked against the platform's subjects. */
export interface PlatformRole {
  /** Kebab-case, unique within the plugin. */
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly rules: readonly PlatformRule[];
}

/**
 * The roles a plugin offers, for `definePlugin({ roles })`. A user may hold several of them: the
 * host applies every grant of a plugin's roles first, then every denial (`inverted`), so that a
 * plugin's denial wins over its own grants whatever its roles are called. Only the type changes:
 * the compiler checks each rule's actions and conditions against the subjects they name.
 *
 * ```ts
 * roles: defineRoles([{ id: "editor", name: "Note editor", rules: [{ action: ["read", "create"], subject: "Note" }] }])
 * ```
 */
export const defineRoles = (roles: readonly PlatformRole[]): readonly PlatformRole[] => roles;

/** Builds an ability from rules, as the API sends them or as a role defines them. */
export const createPlatformAbility = (rules: readonly PlatformRule[] = []): PlatformAbility =>
  // `PlatformRule` is a stricter view of CASL's raw rule (actions tied to their subject, typed
  // conditions); CASL's own type is looser and accepts every one of them.
  createMongoAbility<PlatformAbility>(rules as RawRuleOf<PlatformAbility>[]);

/** Rules that grant every action on every subject. */
export const everything: readonly PlatformRule[] = [{ action: "manage", subject: "all" }];

/** Tags an instance with its subject name: `ability.can("create", instanceOf("Note", note))`. */
export const instanceOf = <Name extends SubjectName>(name: Name, fields: Subjects[Name]["instance"]) =>
  subject(name, { ...fields }) as SubjectInstance<Name>;

/** Tags a plugin status so that rule conditions match against it. */
export const pluginSubject = (fields: PluginFields): SubjectInstance<"Plugin"> => instanceOf("Plugin", fields);
