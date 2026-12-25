<script setup lang="ts">
  import type { BadgeProps } from "@nuxt/ui";
  import { describeApiVersion, type ApiVersion, type ApiVersionView } from "../utils/plugins";

  const props = defineProps<{ versions: readonly ApiVersion[] }>();

  const tones: Record<
    ApiVersionView["status"],
    { color: BadgeProps["color"]; variant: BadgeProps["variant"]; icon?: string }
  > = {
    live: { color: "neutral", variant: "outline" },
    deprecated: { color: "warning", variant: "subtle", icon: "i-lucide-clock-alert" },
    sunset: { color: "error", variant: "subtle", icon: "i-lucide-ban" },
  };

  // Computed at each list update (the list reloads after actions and polls): a sunset date that
  // passes while the page stays open shows at the next refresh.
  const views = computed(() => {
    const now = new Date();
    return props.versions.map(version => describeApiVersion(version, now));
  });
</script>

<template>
  <div class="flex flex-wrap items-center gap-1.5" data-testid="plugin-versions">
    <span class="text-xs text-muted">API</span>
    <UBadge
      v-for="view in views"
      :key="view.label"
      :color="tones[view.status].color"
      :variant="tones[view.status].variant"
      :icon="tones[view.status].icon"
      :data-version="view.label"
      :data-status="view.status"
      size="sm"
    >
      {{ view.text }}
    </UBadge>
  </div>
</template>
