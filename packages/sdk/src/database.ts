/**
 * Database access for plugins.
 *
 * Each plugin owns a Postgres schema named after its id ({@link pluginSchemaName}). It declares its
 * tables in that schema with {@link pluginSchema}, generates its migrations with drizzle-kit and
 * lists their folder in `definePlugin({ migrations })`; the host runs them before enabling it.
 * At runtime the plugin requires {@link PluginDatabase} and opens its connection with
 * {@link connectPluginDatabase}.
 *
 * The connection's `search_path` holds only the plugin's schema. Types and functions of extensions
 * installed in `public` (`citext`, `vector`, `pg_trgm`, ...) are therefore not found by their bare
 * name, in queries or in migrations: qualify them (`public.citext`), or install the extension in
 * the plugin's schema from one of its migrations.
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
import { pluginSchemaName, type Plugin } from "./index";

export { pluginSchemaName };

/** Drizzle instance of a plugin. Its unqualified names resolve in the plugin's schema only. */
export type PluginDb = PgAsyncDatabase<PgQueryResultHKT>;

export interface PluginDatabaseShape {
  /**
   * The database of the calling plugin, the one its {@link Plugin} service names: a plugin cannot
   * ask for another plugin's schema. Every call within the plugin's scope shares one connection
   * pool, closed when the scope closes, that is when the plugin is disabled.
   */
  readonly connect: Effect.Effect<PluginDb, never, Plugin | Scope.Scope>;
}

/** Host service that gives plugins their database. Plugins list it in `requires`. */
export class PluginDatabase extends Context.Service<PluginDatabase, PluginDatabaseShape>()(
  "ntplatform/PluginDatabase"
) {}

/** The calling plugin's database, open until the plugin is disabled. */
export const connectPluginDatabase: Effect.Effect<PluginDb, never, PluginDatabase | Plugin | Scope.Scope> = Effect.gen(
  function* () {
    const database = yield* PluginDatabase;
    return yield* database.connect;
  }
);

/**
 * The plugin's Postgres schema, to declare its tables, enums and views in. Export it from the file
 * drizzle-kit reads, with `schemaFilter: [pluginSchemaName(id)]` in its config: drizzle-kit only
 * creates the schemas it finds exported, and the plugin's first migration must create this one.
 */
export function pluginSchema(pluginId: string): PgSchema {
  return pgSchema(pluginSchemaName(pluginId));
}
