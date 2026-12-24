import { fileURLToPath } from "node:url";
import { definePlugin, type PluginDefinition } from "@neotamia/ntplatform-sdk";
import { PluginDatabase, connectPluginDatabase, type PluginDb } from "@neotamia/ntplatform-sdk/database";
import { Effect } from "effect";

export const migrationsOf = (name: "notes" | "notes-v2" | "journal" | "broken" | "slow") =>
  fileURLToPath(new URL(`./${name}/migrations`, import.meta.url));

/** A plugin with migrations that hands its database to `connected` while it is enabled. */
export function databasePlugin(
  id: "notes" | "journal",
  connected: (db: PluginDb) => void = () => {}
): PluginDefinition {
  return definePlugin({
    id,
    name: id,
    migrations: migrationsOf(id),
    requires: [PluginDatabase],
    enable: Effect.map(connectPluginDatabase, db => {
      connected(db);
    }),
  });
}

/** A plugin whose migration references a type that does not exist. */
export const brokenPlugin = definePlugin({ id: "broken", name: "Broken", migrations: migrationsOf("broken") });

/**
 * Version 2 of the notes plugin: one more migration, and an `enable` that fails when `broken`, to
 * exercise the rollback of `replace`.
 */
export const notesV2 = (broken: boolean): PluginDefinition =>
  definePlugin({
    id: "notes",
    name: "Notes v2",
    migrations: migrationsOf("notes-v2"),
    enable: broken ? Effect.fail(new Error("v2 cannot start")) : Effect.void,
  });

/** A plugin whose only migration takes 400 ms. */
export const slowPlugin = definePlugin({ id: "slow", name: "Slow", migrations: migrationsOf("slow") });
