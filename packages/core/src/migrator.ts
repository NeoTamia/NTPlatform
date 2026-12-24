/**
 * Port through which the plugin manager migrates a plugin's database before enabling it. The core
 * only knows this interface; `@neotamia/ntplatform-database` provides the Drizzle adapter.
 *
 * @module
 */
import { Context, Data, type Effect } from "effect";

/** What the migrator needs to know about a plugin. */
export interface PluginMigrations {
  readonly pluginId: string;
  /** Absolute path of the folder drizzle-kit generated the plugin's migrations into. */
  readonly folder: string;
}

export class MigrationFailed extends Data.TaggedError("MigrationFailed")<{
  readonly pluginId: string;
  readonly cause: unknown;
}> {
  override get message(): string {
    return "migrations failed";
  }
}

export interface PluginMigratorShape {
  /**
   * Applies the migrations of the folder the database does not have yet. Running it again, or from
   * several hosts at once, applies each migration once.
   */
  readonly migrate: (plugin: PluginMigrations) => Effect.Effect<void, MigrationFailed>;
}

/**
 * Optional service of the plugin manager: provide it to the manager's layer, or to
 * `makePluginManager`, when plugins declare migrations.
 */
export class PluginMigrator extends Context.Service<PluginMigrator, PluginMigratorShape>()(
  "ntplatform/PluginMigrator"
) {}
