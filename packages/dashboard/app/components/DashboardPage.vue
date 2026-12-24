<script setup lang="ts">
  import { useAbility } from "@casl/vue";
  import type { AppAbility } from "../utils/ability";

  // Wraps <NuxtPage />, not the layout: a plugin page with `layout: false` or a layout of its own is
  // gated all the same. A host that replaces app.vue keeps this component around its pages.
  const { can } = useAbility<AppAbility>();
  const { ensureLoaded } = usePlugins();
  const gate = usePluginGate();
  // Transient states change on every page, plugin pages included.
  usePluginPolling();

  // The gate and the sidebar need the statuses, whatever the page.
  watch(
    () => can("read", "Plugin"),
    allowed => {
      if (allowed) void ensureLoaded();
    },
    { immediate: true }
  );
</script>

<template>
  <NuxtPage v-if="gate.kind === 'open'" />
  <PluginUnavailable v-else :gate="gate" />
</template>
