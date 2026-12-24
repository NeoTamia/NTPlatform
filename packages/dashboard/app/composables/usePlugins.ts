import type { Ref } from "vue";
import {
  failureLabel,
  isRetryableFailure,
  optimisticStatus,
  type PluginAction,
  type PluginStatus,
} from "../utils/plugins";
import { describeProblem, toProblem, type ProblemDocument } from "../utils/problem";

export interface LoadOptions {
  /** Do not report a failed refresh: the caller reports its own failure, or it is a poll. */
  readonly silent?: boolean;
}

export interface PluginsState {
  readonly plugins: Readonly<Ref<readonly PluginStatus[]>>;
  /** True once a list has arrived. */
  readonly loaded: Readonly<Ref<boolean>>;
  /** Why the first list could not be loaded. Later failures keep the list and show a toast. */
  readonly problem: Readonly<Ref<ProblemDocument | undefined>>;
  /** True while a list request someone asked for (not a silent one) is in flight. */
  readonly refreshing: Readonly<Ref<boolean>>;
  /** Ids with an action in flight. */
  readonly pending: Readonly<Ref<readonly string[]>>;
  /** Fetches the list; resolves with whether it succeeded. Only the latest call updates the state. */
  load(options?: LoadOptions): Promise<boolean>;
  /** Loads the list unless it is loaded or loading. */
  ensureLoaded(): Promise<void>;
  run(plugin: PluginStatus, action: PluginAction): Promise<void>;
}

// The in-flight first load, shared by DashboardPage and the Plugins page.
let firstLoad: Promise<boolean> | undefined;

/**
 * Plugin statuses shared by the whole dashboard (`useState`, so `clearNuxtState` resets them).
 * Actions are optimistic: the row moves to the state the action is heading to at once, then takes
 * the API's answer. After an action, success or not, the list is reloaded, because an action also
 * starts or stops the plugins waiting for that plugin's services.
 */
export function usePlugins(): PluginsState {
  const api = usePluginsApi();
  const toast = useToast();
  const plugins = useState<readonly PluginStatus[]>("ntplatform:plugins", () => []);
  const loaded = useState("ntplatform:plugins:loaded", () => false);
  const problem = useState<ProblemDocument | undefined>("ntplatform:plugins:problem", () => undefined);
  const refreshing = useState("ntplatform:plugins:refreshing", () => false);
  const pending = useState<readonly string[]>("ntplatform:plugins:pending", () => []);
  // Numbers the list requests: a response that is not the latest one is stale and ignored.
  const sequence = useState("ntplatform:plugins:sequence", () => 0);

  const toastProblem = (title: string, found: ProblemDocument) => {
    const description = describeProblem(found);
    toast.add({
      color: "error",
      icon: "i-lucide-circle-alert",
      title,
      ...(description === undefined ? {} : { description }),
    });
  };

  const replace = (next: PluginStatus) => {
    plugins.value = plugins.value.map(plugin => (plugin.id === next.id ? next : plugin));
  };

  const load = async ({ silent = false }: LoadOptions = {}): Promise<boolean> => {
    sequence.value += 1;
    const request = sequence.value;
    // A poll stays out of sight: the Refresh button spins for the loads someone asked for.
    if (!silent) refreshing.value = true;
    try {
      const list = await api.list();
      if (request !== sequence.value) return true;
      // A row with an action in flight keeps its optimistic state until the action answers.
      const current = new Map(plugins.value.map(plugin => [plugin.id, plugin]));
      plugins.value = list.map(plugin =>
        pending.value.includes(plugin.id) ? (current.get(plugin.id) ?? plugin) : plugin
      );
      loaded.value = true;
      problem.value = undefined;
      return true;
    } catch (error) {
      if (request !== sequence.value) return false;
      const found = toProblem(error);
      if (!loaded.value) problem.value = found;
      else if (!silent) toastProblem("Could not refresh the plugins", found);
      return false;
    } finally {
      if (request === sequence.value) refreshing.value = false;
    }
  };

  const ensureLoaded = async () => {
    if (loaded.value) return;
    firstLoad ??= load().finally(() => (firstLoad = undefined));
    await firstLoad;
  };

  const run = async (plugin: PluginStatus, action: PluginAction) => {
    if (pending.value.includes(plugin.id)) return;
    pending.value = [...pending.value, plugin.id];
    replace(optimisticStatus(plugin, action));
    const settle = () => (pending.value = pending.value.filter(id => id !== plugin.id));
    try {
      const next = await api.run(plugin.id, action);
      settle();
      replace(next);
      if (next.state === "failed") {
        const retried = next.failure !== undefined && isRetryableFailure(next.failure.reason);
        toast.add({
          color: retried ? "neutral" : "error",
          icon: retried ? "i-lucide-rotate-cw" : "i-lucide-circle-alert",
          title: retried ? `${next.name} will be retried at the next start` : `${next.name} failed to start`,
          ...(next.failure === undefined
            ? {}
            : { description: `${failureLabel(next.failure.reason)}: ${next.failure.message}` }),
        });
      } else if (next.state === "waiting") {
        // Not an error: the plugin starts by itself once the services it requires are available.
        toast.add({
          color: "neutral",
          icon: "i-lucide-hourglass",
          title: `${next.name} is waiting for its services`,
          ...(next.waitingFor === undefined || next.waitingFor.length === 0
            ? {}
            : { description: next.waitingFor.join(", ") }),
        });
      }
      await load();
    } catch (error) {
      // Restore the row first, so its button never offers the opposite action meanwhile. The
      // action may still have run on the server (its answer was lost): the reload shows that.
      settle();
      replace(plugin);
      const found = toProblem(error);
      toastProblem(found.title, found);
      await load({ silent: true });
    }
  };

  return { plugins, loaded, problem, refreshing, pending, load, ensureLoaded, run };
}
