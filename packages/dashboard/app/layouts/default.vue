<script setup lang="ts">
  const appConfig = useAppConfig();
  const route = useRoute();
  const navigation = useDashboardNavigation();
  const title = computed(() => route.meta.title ?? appConfig.ntplatform.title);

  useHead({ title, titleTemplate: value => (value ? `${value} - ${appConfig.ntplatform.title}` : null) });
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
        <nav aria-label="Dashboard">
          <UNavigationMenu
            v-for="(group, index) in navigation"
            :key="index"
            :collapsed="collapsed"
            :items="group"
            orientation="vertical"
            tooltip
          />
        </nav>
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
        <slot />
      </template>
    </UDashboardPanel>
  </UDashboardGroup>
</template>
