import { useAbility } from "@casl/vue";
import type { AppAbility } from "../utils/ability";
import { isPluginTransient } from "../utils/plugins";

export interface PollingOptions {
  /** First delay, doubled after each poll that changes nothing. */
  readonly initialDelay?: number;
  readonly maxDelay?: number;
}

/**
 * Refreshes the plugin list while a plugin is `enabling`, `migrating` or `waiting`, or failed for a
 * reason the host retries on its own, since those states change without any action. The delay backs off while nothing changes and starts over
 * when a state does. Polling pauses while the page is hidden or the user may not read plugins, and
 * stops for good with the calling component (DashboardPage).
 */
export function usePluginPolling({ initialDelay = 1000, maxDelay = 30_000 }: PollingOptions = {}): void {
  const { plugins, load } = usePlugins();
  const { can } = useAbility<AppAbility>();
  // Changes whenever a transient plugin appears, goes or changes state.
  const transient = computed(() =>
    can("read", "Plugin")
      ? plugins.value
          .filter(plugin => isPluginTransient(plugin))
          .map(plugin => `${plugin.id}:${plugin.state}`)
          .join(",")
      : ""
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = initialDelay;
  let disposed = false;

  const stop = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const schedule = () => {
    stop();
    // A poll in flight when the component goes calls back here: `disposed` ends the loop.
    if (disposed || transient.value === "" || document.visibilityState === "hidden") return;
    timer = setTimeout(async () => {
      timer = undefined;
      const before = transient.value;
      await load({ silent: true });
      // A changed state restarts from the first delay through the watcher below; backing off here
      // too would double that fresh delay at once.
      if (transient.value !== before) return;
      delay = Math.min(delay * 2, maxDelay);
      schedule();
    }, delay);
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") return stop();
    if (disposed || transient.value === "") return;
    delay = initialDelay;
    void load({ silent: true }).then(schedule);
  };

  watch(
    transient,
    () => {
      delay = initialDelay;
      schedule();
    },
    { immediate: true }
  );
  onMounted(() => document.addEventListener("visibilitychange", onVisibilityChange));
  onScopeDispose(() => {
    disposed = true;
    stop();
    document.removeEventListener("visibilitychange", onVisibilityChange);
  });
}
