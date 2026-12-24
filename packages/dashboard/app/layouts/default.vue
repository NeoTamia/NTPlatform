<script setup lang="ts">
  import { useAbility } from "@casl/vue";
  import type { AppAbility } from "../utils/ability";
  import { windowTitle } from "../utils/plugins";

  const appConfig = useAppConfig();
  const route = useRoute();
  const { can } = useAbility<AppAbility>();
  const { ensureLoaded } = usePlugins();
  const navigation = useDashboardNavigation();
  const gate = usePluginGate();
  // Transient states change on every page, plugin pages included: the layout owns the polling.
  usePluginPolling();
  const title = computed(() => route.meta.title ?? appConfig.ntplatform.title);

  // The sidebar needs the statuses to list the enabled plugins, whatever the page.
  watch(
    () => can("read", "Plugin"),
    allowed => {
      if (allowed) void ensureLoaded();
    },
    { immediate: true }
  );

  useHead({
    title: () => route.meta.title,
    titleTemplate: value => windowTitle(value ?? undefined, appConfig.ntplatform.title),
  });
</script>

<template>
  <UDashboardGroup unit="rem">
    <UDashboardSidebar collapsible resizable :ui="{ footer: 'border-t border-default' }">
      <template #header="{ collapsed }">
        <NuxtLink to="/" class="flex items-center gap-2 font-semibold text-highlighted">
          <UIcon name="i-lucide-layers" class="size-5 shrink-0 text-primary" />
          <span v-if="!collapsed" class="truncate">{{ appConfig.ntplatform.title }}</span>
        </NuxtLink>
      </template>

      <template #default="{ collapsed }">
        <UNavigationMenu
          :collapsed="collapsed"
          :items="navigation"
          orientation="vertical"
          tooltip
          aria-label="Dashboard"
        />
      </template>

      <template #footer="{ collapsed }">
        <UColorModeButton :class="collapsed ? '' : 'ms-auto'" />
      </template>
    </UDashboardSidebar>

    <UDashboardPanel>
      <template #header>
        <UDashboardNavbar :title="title">
          <template #right>
            <UColorModeButton class="lg:hidden" />
          </template>
        </UDashboardNavbar>
      </template>

      <template #body>
        <slot v-if="gate.kind === 'open'" />
        <PluginUnavailable v-else :gate="gate" />
      </template>
    </UDashboardPanel>
  </UDashboardGroup>
</template>
