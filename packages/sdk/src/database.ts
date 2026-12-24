/**
 * Database access for plugins.
 *
 * Each plugin owns a Postgres schema named after its id ({@link pluginSchemaName}). It declares its
 * tables in that schema with {@link pluginSchema}, generates its migrations with drizzle-kit and
 * lists their folder in `definePlugin({ migrations })`; the host runs them before enabling it.
 * At runtime the plugin requires {@link PluginDatabase} and opens its connection with
 * {@link connectPluginDatabase}.
 *
 * @example
 * ```ts
 * export const schema = pluginSchema("notes");
 * export const notes = schema.table("notes", { id: uuid("id").primaryKey(), body: text("body").notNull() });
 *
 * export default definePlugin({
 *   id: "notes",
 *   name: "Notes",
 *   migrations: fileURLToPath(new URL("../migrations", import.meta.url)),
 *   requires: [PluginDatabase],
 *   enable: Effect.gen(function* () {
 *     const db = yield* connectPluginDatabase;
 *     // ...
 *   }),
 * });
 * ```
 *
 * @module
 */
import type { PgAsyncDatabase, PgQueryResultHKT, PgSchema } from "drizzle-orm/pg-core";
import { pgSchema } from "drizzle-orm/pg-core";
import { Context, Effect, type Scope } from "effect";
import { Plugin } from "./index";

/** Drizzle instance of a plugin. Its unqualified names resolve in the plugin's schema only. */
export type PluginDb = PgAsyncDatabase<PgQueryResultHKT>;

export interface PluginDatabaseShape {
  /**
   * Opens the database connection of a plugin. The connection is closed when the scope closes, that
   * is when the plugin is disabled.
   */
  readonly connect: (pluginId: string) => Effect.Effect<PluginDb, never, Scope.Scope>;
}

/** Host service that gives plugins their database. Plugins list it in `requires`. */
export class PluginDatabase extends Context.Service<PluginDatabase, PluginDatabaseShape>()(
  "ntplatform/PluginDatabase"
) {}

/** The calling plugin's database, open until the plugin is disabled. */
export const connectPluginDatabase: Effect.Effect<PluginDb, never, PluginDatabase | Plugin | Scope.Scope> = Effect.gen(
  function* () {
    const { id } = yield* Plugin;
    const database = yield* PluginDatabase;
    return yield* database.connect(id);
  }
);

/** Longest Postgres identifier, in bytes; longer names are truncated, not rejected. */
const MAX_IDENTIFIER_LENGTH = 63;

/**
 * Postgres schema of a plugin: `plugin_` followed by its id with `_` for `-`. Plugin ids hold no
 * `_`, so two plugins never share a schema.
 *
 * @throws Error when the name would be longer than a Postgres identifier.
 */
export function pluginSchemaName(pluginId: string): string {
  const name = `plugin_${pluginId.replaceAll("-", "_")}`;
  if (name.length > MAX_IDENTIFIER_LENGTH) {
    throw new Error(`Plugin id "${pluginId}" is too long for a database schema name`);
  }
  return name;
}

/**
 * The plugin's Postgres schema, to declare its tables, enums and views in. Export it from the file
 * drizzle-kit reads, with `schemaFilter: [pluginSchemaName(id)]` in its config: drizzle-kit only
 * creates the schemas it finds exported, and the plugin's first migration must create this one.
 */
export function pluginSchema(pluginId: string): PgSchema {
  return pgSchema(pluginSchemaName(pluginId));
}
