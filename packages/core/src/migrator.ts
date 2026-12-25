/**
 * Port through which the plugin manager migrates a plugin's database before enabling it. The core
 * only knows this interface; `@neotamia/ntplatform-database` provides the Drizzle adapter.
 *
 * @module
 */
import { Context, Data, type Duration, type Effect } from "effect";

/** What the migrator needs to know about a plugin. */
export interface PluginMigrations {
  readonly pluginId: string;
  /** Absolute path of the folder drizzle-kit generated the plugin's migrations into. */
  readonly folder: string;
  /**
   * How long the manager waits for this run (its `migrationTimeout`). A migrator that waits for
   * another host's run of the same plugin gives up well within it, with {@link MigrationLocked}.
   */
  readonly timeout: Duration.Duration;
}

export class MigrationFailed extends Data.TaggedError("MigrationFailed")<{
  readonly pluginId: string;
  /** What the database answered: kept for the host, never logged nor served (it may quote SQL). */
  readonly cause: unknown;
  /**
   * The SQLSTATE of the database's answer (`42704`), when it has one: five letters or digits,
   * shown in the plugin's failure message.
   */
  readonly sqlState?: string;
}> {
  override get message(): string {
    return "migrations failed";
  }
}

/** Another run of the same plugin's migrations (on another host) held them longer than the wait. */
export class MigrationLocked extends Data.TaggedError("MigrationLocked")<{
  readonly pluginId: string;
  readonly waited: Duration.Duration;
}> {
  override get message(): string {
    return "another host was still migrating the plugin";
  }
}

export interface PluginMigratorShape {
  /**
   * Applies the migrations of the folder the database does not have yet. Running it again, or from
   * several hosts at once, applies each migration once.
   *
   * Interrupting the effect cancels the run: the migrator undoes what the run applied, lets go of
   * whatever keeps other hosts waiting (its lock), and only then lets the interruption end. The
   * manager interrupts it only when the host stops; a timeout or an interrupted caller only stops
   * waiting for it. A run that completed before the cancellation took effect stays applied.
   */
  readonly migrate: (plugin: PluginMigrations) => Effect.Effect<void, MigrationFailed | MigrationLocked>;
}

/**
 * Optional service of the plugin manager: provide it to the manager's layer, or to
 * `makePluginManager`, when plugins declare migrations.
 */
export class PluginMigrator extends Context.Service<PluginMigrator, PluginMigratorShape>()(
  "ntplatform/PluginMigrator"
) {}
