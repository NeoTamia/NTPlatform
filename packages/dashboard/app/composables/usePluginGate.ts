import { useAbility } from "@casl/vue";
import type { ComputedRef } from "vue";
import type { AppAbility } from "../utils/ability";
import { pluginIdOfPath, type PluginStatus } from "../utils/plugins";
import type { ProblemDocument } from "../utils/problem";

export type PluginGate =
  | { readonly kind: "open" }
  | { readonly kind: "loading" }
  | { readonly kind: "forbidden"; readonly id: string }
  | { readonly kind: "problem"; readonly id: string; readonly problem: ProblemDocument }
  | { readonly kind: "unknown"; readonly id: string }
  | { readonly kind: "unavailable"; readonly plugin: PluginStatus };

/** Whether the current route may render: plugin pages render only while their plugin is enabled. */
export function usePluginGate(): ComputedRef<PluginGate> {
  const route = useRoute();
  const { can } = useAbility<AppAbility>();
  const { plugins, loaded, problem } = usePlugins();

  return computed((): PluginGate => {
    const id = pluginIdOfPath(route.path);
    if (id === undefined) return { kind: "open" };
    if (!can("read", "Plugin")) return { kind: "forbidden", id };
    if (!loaded.value)
      return problem.value === undefined ? { kind: "loading" } : { kind: "problem", id, problem: problem.value };
    const plugin = plugins.value.find(candidate => candidate.id === id);
    if (plugin === undefined) return { kind: "unknown", id };
    return plugin.state === "enabled" ? { kind: "open" } : { kind: "unavailable", plugin };
  });
}
