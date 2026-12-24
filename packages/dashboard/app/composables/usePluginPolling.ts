import { isPluginTransient } from "../utils/plugins";

export interface PollingOptions {
  /** First delay, doubled after each poll that changes nothing. */
  readonly initialDelay?: number;
  readonly maxDelay?: number;
}

/**
 * Refreshes the plugin list while a plugin is `enabling`, `migrating` or `waiting`, since those
 * states change without any action. The delay backs off while nothing changes and starts over
 * when a state does. Polling pauses while the page is hidden and stops with the calling component.
 */
export function usePluginPolling({ initialDelay = 1000, maxDelay = 30_000 }: PollingOptions = {}): void {
  const { plugins, load } = usePlugins();
  // Changes whenever a transient plugin appears, goes or changes state.
  const transient = computed(() =>
    plugins.value
      .filter(plugin => isPluginTransient(plugin.state))
      .map(plugin => `${plugin.id}:${plugin.state}`)
      .join(",")
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  let delay = initialDelay;

  const stop = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const schedule = () => {
    stop();
    if (transient.value === "" || document.visibilityState === "hidden") return;
    timer = setTimeout(async () => {
      timer = undefined;
      await load({ silent: true });
      delay = Math.min(delay * 2, maxDelay);
      schedule();
    }, delay);
  };
  const onVisibilityChange = () => {
    if (document.visibilityState === "hidden") return stop();
    if (transient.value === "") return;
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
    stop();
    document.removeEventListener("visibilitychange", onVisibilityChange);
  });
}
