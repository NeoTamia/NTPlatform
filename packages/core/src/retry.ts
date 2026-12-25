/**
 * Periodic retry of the plugins whose failure may pass: an enable cut short (`interrupted`),
 * migrations another host still held (`locked`) or that outlived the manager's wait (`pending`).
 * Without it, such a plugin stays failed until something calls `enableAll`, usually the next start.
 *
 * Each check calls the manager's `retryFailed`, which retries only the plugins failed for one of
 * those reasons at least one interval ago and never a plugin disabled explicitly. A failure that
 * someone else just retried (an admin, the plugin loader's own retries of an upgrade) is therefore
 * left to them for another interval. Checks run one after the other, never two at once; a check
 * that finds nothing to retry does not wait for the manager's running operation.
 *
 * @module
 */
import { Duration, Effect, Layer, Schedule, type Scope } from "effect";
import { PluginManager } from "./manager";

export interface PluginRetryOptions {
  /**
   * Time between two checks, and how old a failure must be before a check retries it. Defaults to
   * 30 seconds.
   */
  readonly interval?: Duration.Input;
}

/**
 * Retries the plugins that failed for a reason that may pass, every `interval`, until the scope
 * closes. Close that scope before stopping the plugins (`disableAll`), or a check may start a
 * plugin again: closing it interrupts a check that runs, which leaves its plugin `interrupted`.
 */
export const retryFailedPlugins = (
  options: PluginRetryOptions = {}
): Effect.Effect<void, never, PluginManager | Scope.Scope> =>
  Effect.gen(function* () {
    const manager = yield* PluginManager;
    const interval = Duration.fromInputUnsafe(options.interval ?? "30 seconds");
    yield* Effect.forkScoped(
      manager.retryFailed({ olderThan: interval }).pipe(Effect.repeat(Schedule.spaced(interval)), Effect.asVoid)
    );
  });

/** {@link retryFailedPlugins} for the lifetime of the layer. */
export const PluginRetryLayer = (options: PluginRetryOptions = {}): Layer.Layer<never, never, PluginManager> =>
  Layer.effectDiscard(retryFailedPlugins(options));
