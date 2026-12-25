<script setup lang="ts">
  import type { BadgeProps } from "@nuxt/ui";
  import { isPluginBusy, isRetryableFailure, type PluginStatus } from "../utils/plugins";

  const props = defineProps<{ plugin: PluginStatus }>();

  const badge = computed((): { label: string; color: BadgeProps["color"]; icon?: string } => {
    switch (props.plugin.state) {
      case "enabled":
        return { label: "Enabled", color: "success" };
      case "enabling":
        return { label: "Starting", color: "info", icon: "i-lucide-loader-circle" };
      case "migrating":
        return { label: "Migrating", color: "info", icon: "i-lucide-loader-circle" };
      case "failed":
        // The host retries these on its own: not an error for the admin to fix. This assumes a host
        // that runs the core's `retryFailedPlugins`, as apps/api does (see the README).
        return props.plugin.failure !== undefined && isRetryableFailure(props.plugin.failure.reason)
          ? { label: "Retried automatically", color: "neutral", icon: "i-lucide-rotate-cw" }
          : { label: "Failed", color: "error" };
      case "waiting":
        return { label: "Waiting", color: "neutral", icon: "i-lucide-hourglass" };
      case "disabled":
        return { label: "Disabled", color: "neutral" };
      case "registered":
        return { label: "Registered", color: "neutral" };
    }
  });
</script>

<template>
  <UBadge
    :color="badge.color"
    :icon="badge.icon"
    :ui="{ leadingIcon: isPluginBusy(plugin.state) ? 'animate-spin' : '' }"
    variant="subtle"
    data-testid="plugin-state"
  >
    {{ badge.label }}
  </UBadge>
</template>
