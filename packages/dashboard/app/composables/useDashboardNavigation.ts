import type { NavigationMenuItem } from "@nuxt/ui";
import type { ComputedRef } from "vue";

/** Sidebar entries: the core pages, then one entry per plugin layer, sorted by label. */
export function useDashboardNavigation(): ComputedRef<NavigationMenuItem[][]> {
  const appConfig = useAppConfig();

  return computed(() => {
    const plugins = Object.entries(appConfig.ntplatform.plugins)
      .map(([id, entry]): NavigationMenuItem => ({
        label: entry.label,
        icon: entry.icon ?? "i-lucide-blocks",
        to: entry.to ?? `/plugins/${id}`,
      }))
      .toSorted((left, right) => String(left.label).localeCompare(String(right.label)));

    const core: NavigationMenuItem[] = [{ label: "Plugins", icon: "i-lucide-puzzle", to: "/plugins", exact: true }];
    return plugins.length === 0 ? [core] : [core, [{ label: "Installed", type: "label" }, ...plugins]];
  });
}
