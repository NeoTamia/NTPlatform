/**
 * Periodic retry of the plugins whose failure may pass: an enable cut short (`interrupted`),
 * migrations another host still held (`locked`) or that outlived the manager's wait (`pending`).
 * Without it, such a plugin stays failed until something calls `enableAll`, usually the next start.
 *
 * Each check calls the manager's `retryFailed`, which retries only the plugins failed for one of
 * those reasons long enough ago and never a plugin disabled explicitly. A failure that someone
 * else just retried (an admin, the plugin loader's own retries of an upgrade) is therefore left to
 * them for another interval. A plugin that fails again waits twice as long before the next retry,
 * up to `maxInterval`. A plugin whose migrations still run on this host is left until they end.
 * A retry's migrations wait at most `migrationTimeout` (another host's lock: half of it), so that
 * the manager is never held long by a retry. Checks run one after the other, never two at once; a
 * check that finds nothing to retry does not wait for the manager's running operation. A check
 * that dies is logged (Effect's logger) and the next one runs as planned.
 *
 * @module
 */
import { Duration, Effect, Layer, Schedule, type Scope } from "effect";
import { errorType } from "./error-type";
import { PluginManager } from "./manager";

export interface PluginRetryOptions {
  /**
   * Time between two checks, and how old a failure must be before a check retries it. Defaults to
   * 30 seconds; zero means 1 second.
   */
  readonly interval?: Duration.Input;
  /** Longest wait before retrying a plugin that keeps failing. Defaults to 10 minutes. */
  readonly maxInterval?: Duration.Input;
  /** How long a retry's migrations may run, see `RetryFailedOptions`. Defaults to its default. */
  readonly migrationTimeout?: Duration.Input;
}

/**
 * Retries the plugins that failed for a reason that may pass, every `interval`, until the scope
 * closes.
 */
export const retryFailedPlugins = (
  options: PluginRetryOptions = {}
): Effect.Effect<void, never, PluginManager | Scope.Scope> =>
  Effect.gen(function* () {
    const manager = yield* PluginManager;
    const given = Duration.fromInputUnsafe(options.interval ?? "30 seconds");
    // A zero interval would check without pause.
    const interval = Duration.isZero(given) ? Duration.seconds(1) : given;
    const check = manager
      .retryFailed({
        olderThan: interval,
        backoff: { max: options.maxInterval ?? "10 minutes" },
        ...(options.migrationTimeout === undefined ? {} : { migrationTimeout: options.migrationTimeout }),
      })
      .pipe(
        // A defect in one check is logged, by its type only; the next check runs as planned.
        Effect.catchDefect(defect => Effect.logError("plugin retry check failed", { errorType: errorType(defect) }))
      );
    yield* Effect.forkScoped(check.pipe(Effect.repeat(Schedule.spaced(interval)), Effect.asVoid));
  });

/** {@link retryFailedPlugins} for the lifetime of the layer. */
export const PluginRetryLayer = (options: PluginRetryOptions = {}): Layer.Layer<never, never, PluginManager> =>
  Layer.effectDiscard(retryFailedPlugins(options));
