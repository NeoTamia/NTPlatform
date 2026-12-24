/**
 * Authorization vocabulary shared by the API and the dashboard: what a user may do (actions) to
 * what (subjects). Both sides build a CASL ability from the same rules, so the dashboard can hide
 * what the API would refuse with a 403.
 *
 * @module
 */
import { createMongoAbility, subject, type ForcedSubject, type MongoAbility, type RawRuleOf } from "@casl/ability";
import type { PluginStatus } from "./plugins";

/** `manage` is CASL's wildcard action: it matches every action. */
export type PlatformAction = "manage" | "read" | "enable" | "disable";

/** A plugin as a CASL subject, so rules can match on its fields (`{ id: "example" }`). */
export type PluginSubject = PluginStatus & ForcedSubject<"Plugin">;

/** `all` is CASL's wildcard subject: it matches every subject. */
export type PlatformSubject = "all" | "Plugin" | PluginSubject;

export type PlatformAbility = MongoAbility<[PlatformAction, PlatformSubject]>;
export type PlatformRule = RawRuleOf<PlatformAbility>;

/** Builds an ability from rules, as the API sends them or as a role defines them. */
export const createPlatformAbility = (rules: readonly PlatformRule[] = []): PlatformAbility =>
  createMongoAbility<PlatformAbility>([...rules]);

/** Rules that grant every action on every subject. */
export const everything: readonly PlatformRule[] = [{ action: "manage", subject: "all" }];

/** Tags a plugin status so that rule conditions match against it. */
export const pluginSubject = (status: PluginStatus): PluginSubject => subject("Plugin", { ...status });
