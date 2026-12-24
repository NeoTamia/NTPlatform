import type { Ref } from "vue";
import { failureLabel, optimisticStatus, type PluginAction, type PluginStatus } from "../utils/plugins";
import { toProblem, type ProblemDocument } from "../utils/problem";

export interface PluginsState {
  readonly plugins: Readonly<Ref<readonly PluginStatus[]>>;
  /** True until the first list arrives. */
  readonly loading: Readonly<Ref<boolean>>;
  /** Why the list could not be loaded. */
  readonly problem: Readonly<Ref<ProblemDocument | undefined>>;
  /** Ids with an action in flight. */
  readonly pending: Readonly<Ref<ReadonlySet<string>>>;
  load(): Promise<void>;
  run(plugin: PluginStatus, action: PluginAction): Promise<void>;
}

/**
 * Plugin list with optimistic actions: the row moves to the state the action is heading to at
 * once, takes the API's answer when it arrives, and rolls back with an error toast on a problem.
 */
export function usePlugins(): PluginsState {
  const api = usePluginsApi();
  const toast = useToast();
  const plugins = ref<readonly PluginStatus[]>([]);
  const loading = ref(true);
  const problem = ref<ProblemDocument>();
  const pending = ref<ReadonlySet<string>>(new Set());

  const replace = (next: PluginStatus) => {
    plugins.value = plugins.value.map(plugin => (plugin.id === next.id ? next : plugin));
  };
  const setPending = (id: string, inFlight: boolean) => {
    const ids = new Set(pending.value);
    if (inFlight) ids.add(id);
    else ids.delete(id);
    pending.value = ids;
  };

  const load = async () => {
    try {
      plugins.value = await api.list();
      problem.value = undefined;
    } catch (error) {
      problem.value = toProblem(error);
    } finally {
      loading.value = false;
    }
  };

  const run = async (plugin: PluginStatus, action: PluginAction) => {
    if (pending.value.has(plugin.id)) return;
    setPending(plugin.id, true);
    replace(optimisticStatus(plugin, action));
    try {
      const next = await api.run(plugin.id, action);
      replace(next);
      if (next.state === "failed") {
        toast.add({
          color: "error",
          icon: "i-lucide-circle-alert",
          title: `${next.name} failed to start`,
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
      // Enabling or disabling a provider starts or stops the plugins waiting for its services.
      await load();
    } catch (error) {
      replace(plugin);
      const { title, detail } = toProblem(error);
      toast.add({
        color: "error",
        icon: "i-lucide-circle-alert",
        title,
        ...(detail === undefined ? {} : { description: detail }),
      });
    } finally {
      setPending(plugin.id, false);
    }
  };

  return { plugins, loading, problem, pending, load, run };
}
