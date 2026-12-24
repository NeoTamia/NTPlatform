import { subject } from "@casl/ability";
import { useAbility } from "@casl/vue";
import type { NavigationMenuItem } from "@nuxt/ui";
import type { ComputedRef } from "vue";
import type { AppAbility } from "../utils/ability";
import { pluginIdOfPath } from "../utils/plugins";

/** Code point order, the same on every machine (unlike `localeCompare`). */
const byCodePoint = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

/**
 * Sidebar entries: the core pages, then one entry per enabled plugin that the user may read. A
 * plugin declares its entry with `definePageMeta({ navigation })` on its /plugins/<id> page, so it
 * can only add an entry for itself.
 */
export function useDashboardNavigation(): ComputedRef<NavigationMenuItem[][]> {
  const router = useRouter();
  const { can } = useAbility<AppAbility>();
  const { plugins } = usePlugins();

  return computed(() => {
    // Enabled plugins the user may read, checked on each plugin (`subject()` gets a copy).
    const visible = new Set(
      plugins.value
        .filter(plugin => plugin.state === "enabled" && can("read", subject("Plugin", { ...plugin })))
        .map(plugin => plugin.id)
    );
    const entries = can("read", "Plugin")
      ? router
          .getRoutes()
          .flatMap((route): NavigationMenuItem[] => {
            const id = pluginIdOfPath(route.path);
            const entry = route.meta.navigation;
            if (id === undefined || entry === undefined || route.path !== `/plugins/${id}` || !visible.has(id))
              return [];
            return [{ label: entry.label, icon: entry.icon ?? "i-lucide-blocks", to: route.path }];
          })
          .toSorted((left, right) => byCodePoint(String(left.label), String(right.label)))
      : [];

    const core: NavigationMenuItem[] = [{ label: "Plugins", icon: "i-lucide-puzzle", to: "/plugins", exact: true }];
    return entries.length === 0 ? [core] : [core, [{ label: "Installed", type: "label" }, ...entries]];
  });
}
