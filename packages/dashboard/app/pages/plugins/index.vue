<script setup lang="ts">
  import { subject } from "@casl/ability";
  import { useAbility } from "@casl/vue";
  import type { AppAbility } from "../../utils/ability";
  import {
    failureLabel,
    isPluginBusy,
    pluginActionFor,
    type PluginAction,
    type PluginStatus,
  } from "../../utils/plugins";

  definePageMeta({ title: "Plugins" });

  const appConfig = useAppConfig();
  const { can } = useAbility<AppAbility>();
  const { plugins, loading, problem, pending, load, run } = usePlugins();

  const canRead = computed(() => can("read", "Plugin"));
  // `subject()` tags its argument, so it gets a copy rather than the reactive row.
  const allowed = (plugin: PluginStatus, action: PluginAction) => can(action, subject("Plugin", { ...plugin }));
  const pageOf = (plugin: PluginStatus) => {
    const entry = appConfig.ntplatform.plugins[plugin.id];
    return entry === undefined ? undefined : (entry.to ?? `/plugins/${plugin.id}`);
  };

  onMounted(() => {
    if (canRead.value) void load();
  });
</script>

<template>
  <div class="mx-auto flex w-full max-w-4xl flex-col gap-4">
    <p class="text-sm text-muted">
      Enable or disable the plugins installed on this host. Changes apply without a restart.
    </p>

    <UAlert
      v-if="!canRead"
      color="neutral"
      variant="subtle"
      icon="i-lucide-lock"
      title="You cannot see the plugins"
      description="Ask an administrator for access."
    />

    <div v-else-if="loading" class="flex flex-col gap-3" aria-busy="true" aria-label="Loading plugins">
      <USkeleton v-for="index in 3" :key="index" class="h-20 w-full" />
    </div>

    <UAlert
      v-else-if="problem"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      :title="problem.title"
      :description="problem.detail"
      :actions="[{ label: 'Retry', color: 'neutral', variant: 'outline', onClick: () => load() }]"
    />

    <UEmpty
      v-else-if="plugins.length === 0"
      icon="i-lucide-puzzle"
      title="No plugin installed"
      description="Add a plugin package to the host, then reload this page."
    />

    <ul v-else class="flex flex-col gap-3" aria-label="Plugins">
      <li v-for="plugin in plugins" :key="plugin.id" :data-plugin="plugin.id">
        <UCard :ui="{ body: 'flex flex-col gap-3 sm:flex-row sm:items-start' }">
          <div class="flex min-w-0 flex-1 flex-col gap-1">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="font-medium text-highlighted">{{ plugin.name }}</h2>
              <PluginStateBadge :plugin="plugin" />
            </div>
            <p class="font-mono text-xs text-muted">{{ plugin.id }}</p>
            <template v-if="plugin.state === 'waiting'">
              <p v-if="plugin.waitingFor?.length" class="text-sm text-toned" data-testid="plugin-waiting">
                Waiting for <span class="font-mono">{{ plugin.waitingFor.join(", ") }}</span
                >. It starts by itself when they are available.
              </p>
              <p v-if="plugin.suspendedBy" class="text-sm text-toned">
                It was running until <span class="font-mono">{{ plugin.suspendedBy }}</span> was disabled.
              </p>
            </template>
            <p
              v-if="plugin.state === 'failed' && plugin.failure"
              class="text-sm break-words text-error"
              data-testid="plugin-failure"
            >
              <span class="font-medium">{{ failureLabel(plugin.failure.reason) }}:</span> {{ plugin.failure.message }}
            </p>
          </div>

          <div class="flex shrink-0 items-center gap-2">
            <UButton
              v-if="pageOf(plugin) && plugin.state === 'enabled'"
              :to="pageOf(plugin)"
              color="neutral"
              variant="ghost"
              trailing-icon="i-lucide-arrow-right"
            >
              Open
            </UButton>
            <UTooltip :disabled="allowed(plugin, pluginActionFor(plugin.state))" text="You are not allowed to do this">
              <UButton
                :aria-label="`${pluginActionFor(plugin.state) === 'enable' ? 'Enable' : 'Disable'} ${plugin.name}`"
                :color="pluginActionFor(plugin.state) === 'enable' ? 'primary' : 'neutral'"
                :variant="pluginActionFor(plugin.state) === 'enable' ? 'solid' : 'outline'"
                :loading="pending.has(plugin.id) || isPluginBusy(plugin.state)"
                :disabled="!allowed(plugin, pluginActionFor(plugin.state)) || isPluginBusy(plugin.state)"
                @click="run(plugin, pluginActionFor(plugin.state))"
              >
                {{ pluginActionFor(plugin.state) === "enable" ? "Enable" : "Disable" }}
              </UButton>
            </UTooltip>
          </div>
        </UCard>
      </li>
    </ul>
  </div>
</template>
