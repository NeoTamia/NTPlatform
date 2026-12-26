<script setup lang="ts">
  import { windowTitle } from "../utils/plugins";

  const appConfig = useAppConfig();
  const route = useRoute();
  const navigation = useDashboardNavigation();
  const title = computed(() => route.meta.title ?? appConfig.ntplatform.title);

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
        <!-- Empty here: an authentication layer replaces it with the signed-in account. -->
        <DashboardAccount :collapsed="collapsed" />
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
        <!-- DashboardPage (app.vue) gates plugin pages, whatever their layout. -->
        <slot />
      </template>
    </UDashboardPanel>
  </UDashboardGroup>
</template>
