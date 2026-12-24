import { subject } from "@casl/ability";
import { useAbility } from "@casl/vue";
import type { ComputedRef } from "vue";
import type { AppAbility } from "../utils/ability";
import { pluginIdOfPath, type PluginStatus } from "../utils/plugins";
import type { ProblemDocument } from "../utils/problem";
import { OWNER_META_KEY } from "../utils/routes";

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
    // The owner stamped at build time, so a plugin route is gated wherever it lives.
    const owner = route.meta[OWNER_META_KEY];
    const id = typeof owner === "string" ? owner : pluginIdOfPath(route.path);
    if (id === undefined) return { kind: "open" };
    if (!can("read", "Plugin")) return { kind: "forbidden", id };
    if (!loaded.value)
      return problem.value === undefined ? { kind: "loading" } : { kind: "problem", id, problem: problem.value };
    const plugin = plugins.value.find(candidate => candidate.id === id);
    if (plugin === undefined) return { kind: "unknown", id };
    // `subject()` tags its argument, so it gets a copy rather than the reactive row.
    if (!can("read", subject("Plugin", { ...plugin }))) return { kind: "forbidden", id };
    return plugin.state === "enabled" ? { kind: "open" } : { kind: "unavailable", plugin };
  });
}
