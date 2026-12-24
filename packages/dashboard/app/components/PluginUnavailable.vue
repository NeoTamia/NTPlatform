<script setup lang="ts">
  import type { PluginGate } from "../composables/usePluginGate";
  import { describeProblem } from "../utils/problem";

  const props = defineProps<{ gate: Exclude<PluginGate, { kind: "open" }> }>();

  const content = computed((): { title: string; description?: string } => {
    const { gate } = props;
    switch (gate.kind) {
      case "loading":
        return { title: "Loading the plugin" };
      case "forbidden":
        return { title: "You cannot see this plugin", description: "Ask an administrator for access." };
      case "problem": {
        const description = describeProblem(gate.problem);
        return { title: gate.problem.title, ...(description === undefined ? {} : { description }) };
      }
      case "unknown":
        return { title: "Plugin unavailable", description: `No plugin "${gate.id}" is installed on this host.` };
      case "unavailable":
        return {
          title: `${gate.plugin.name} is not enabled`,
          description: "Its pages are available while the plugin is enabled. Check its state on the Plugins page.",
        };
    }
  });
</script>

<template>
  <div v-if="gate.kind === 'loading'" role="status" aria-label="Loading the plugin" class="flex flex-col gap-3">
    <div class="h-8 w-48 animate-pulse rounded-md bg-elevated" />
    <div class="h-32 w-full animate-pulse rounded-md bg-elevated" />
  </div>
  <UEmpty
    v-else
    icon="i-lucide-plug-zap"
    :title="content.title"
    :description="content.description"
    :actions="[{ label: 'Go to Plugins', to: '/plugins', color: 'neutral', variant: 'outline' }]"
    data-testid="plugin-unavailable"
  >
    <template v-if="gate.kind === 'unavailable'" #footer>
      <PluginStateBadge :plugin="gate.plugin" />
    </template>
  </UEmpty>
</template>
