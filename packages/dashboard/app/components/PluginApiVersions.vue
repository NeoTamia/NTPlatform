<script setup lang="ts">
  import type { BadgeProps } from "@nuxt/ui";
  import { describeApiVersion, type ApiVersion, type ApiVersionView } from "../utils/plugins";

  const props = defineProps<{ versions: readonly ApiVersion[] }>();

  const tones: Record<
    ApiVersionView["status"],
    { color: BadgeProps["color"]; variant: BadgeProps["variant"]; icon?: string }
  > = {
    live: { color: "neutral", variant: "outline" },
    scheduled: { color: "warning", variant: "outline", icon: "i-lucide-calendar-clock" },
    deprecated: { color: "warning", variant: "subtle", icon: "i-lucide-clock-alert" },
    sunset: { color: "error", variant: "subtle", icon: "i-lucide-ban" },
  };

  // Computed at each list update (the list reloads after actions and polls): a date that passes
  // while the page stays open shows at the next refresh.
  const views = computed(() => {
    const now = new Date();
    return props.versions.map(version => describeApiVersion(version, now));
  });
</script>

<template>
  <div class="flex flex-wrap items-center gap-1.5" data-testid="plugin-versions">
    <span class="text-xs text-muted">API</span>
    <template v-for="view in views" :key="view.label">
      <ULink
        v-if="view.href"
        :to="view.href"
        external
        target="_blank"
        rel="noopener noreferrer"
        class="rounded-md"
        :data-version-link="view.label"
      >
        <UBadge
          :color="tones[view.status].color"
          :variant="tones[view.status].variant"
          :icon="tones[view.status].icon"
          trailing-icon="i-lucide-external-link"
          :data-version="view.label"
          :data-status="view.status"
          size="sm"
        >
          {{ view.text }}
        </UBadge>
        <span class="sr-only">(opens in a new tab)</span>
      </ULink>
      <UBadge
        v-else
        :color="tones[view.status].color"
        :variant="tones[view.status].variant"
        :icon="tones[view.status].icon"
        :data-version="view.label"
        :data-status="view.status"
        size="sm"
      >
        {{ view.text }}
      </UBadge>
    </template>
  </div>
</template>
