<script setup lang="ts">
  import { subject } from "@casl/ability";
  import { useAbility } from "@casl/vue";
  import type { AppAbility } from "../../utils/ability";
  import {
    failureLabel,
    isPluginBusy,
    isRetryableFailure,
    pluginActionsFor,
    type PluginAction,
    type PluginStatus,
  } from "../../utils/plugins";
  import { describeProblem } from "../../utils/problem";

  definePageMeta({ title: "Plugins" });

  const router = useRouter();
  const { can } = useAbility<AppAbility>();
  const { plugins, loaded, problem, refreshing, pending, load, ensureLoaded, run } = usePlugins();
  const { failures: loadFailures, load: loadFailuresList } = usePluginLoadFailures();

  const canRead = computed(() => can("read", "Plugin"));
  // The rights may arrive after the page mounts (an ability source that loads them, a sign-in).
  watch(
    canRead,
    allowed => {
      if (!allowed) return;
      void ensureLoaded();
      void loadFailuresList();
    },
    { immediate: true }
  );
  // The list may come from another page: coming back to this one shows fresh states.
  onMounted(() => {
    if (canRead.value && loaded.value) void load({ silent: true });
  });
  const refresh = () => {
    void load();
    void loadFailuresList();
  };

  // `subject()` tags its argument, so it gets a copy rather than the reactive row.
  const allowed = (plugin: PluginStatus, action: PluginAction) => can(action, subject("Plugin", { ...plugin }));
  const deniedOf = (plugin: PluginStatus, action: PluginAction) => !allowed(plugin, action);
  const labelOf = (action: PluginAction) => (action === "enable" ? "Enable" : "Disable");
  const pageOf = (plugin: PluginStatus) => {
    const path = `/plugins/${plugin.id}`;
    return router.getRoutes().some(route => route.path === path) ? path : undefined;
  };

  // The button stays focusable when denied (`aria-disabled`), so its tooltip can explain why.
  const act = (plugin: PluginStatus, action: PluginAction) => {
    if (deniedOf(plugin, action)) return;
    void run(plugin, action);
  };
</script>

<template>
  <div class="mx-auto flex w-full max-w-4xl flex-col gap-4">
    <div class="flex items-start justify-between gap-3">
      <p class="text-sm text-muted">
        Enable or disable the plugins installed on this host. Changes apply without a restart.
      </p>
      <UButton
        v-if="canRead && loaded"
        color="neutral"
        variant="ghost"
        icon="i-lucide-refresh-cw"
        :loading="refreshing"
        @click="refresh()"
      >
        Refresh
      </UButton>
    </div>

    <UAlert
      v-if="!canRead"
      color="neutral"
      variant="subtle"
      icon="i-lucide-lock"
      title="You cannot see the plugins"
      description="Ask an administrator for access."
    />

    <UAlert
      v-else-if="!loaded && problem"
      color="error"
      variant="subtle"
      icon="i-lucide-circle-alert"
      :title="problem.title"
      :description="describeProblem(problem)"
      :actions="[{ label: 'Retry', color: 'neutral', variant: 'outline', onClick: refresh }]"
    />

    <div v-else-if="!loaded" class="flex flex-col gap-3" role="status" aria-label="Loading plugins">
      <!-- Plain placeholders: USkeleton is a live region of its own, inside this status. -->
      <div v-for="index in 3" :key="index" class="h-20 w-full animate-pulse rounded-md bg-elevated" />
    </div>

    <UEmpty
      v-else-if="plugins.length === 0"
      icon="i-lucide-puzzle"
      title="No plugin installed"
      description="Add a plugin package to the host, then rebuild the dashboard."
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
            <PluginApiVersions v-if="plugin.versions?.length" :versions="plugin.versions" />
            <template v-if="plugin.state === 'waiting'">
              <p v-if="plugin.waitingFor?.length" class="text-sm text-toned" data-testid="plugin-waiting">
                Waiting for
                <template v-for="(service, index) in plugin.waitingFor" :key="service"
                  >{{ index === 0 ? "" : ", " }}<span class="font-mono">{{ service }}</span></template
                >. It starts by itself when they are available.
              </p>
              <p v-if="plugin.suspendedBy" class="text-sm text-toned">
                It was running until <span class="font-mono">{{ plugin.suspendedBy }}</span> was disabled.
              </p>
            </template>
            <p
              v-if="plugin.state === 'failed' && plugin.failure"
              class="text-sm break-words"
              :class="isRetryableFailure(plugin.failure.reason) ? 'text-toned' : 'text-error'"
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
            <UTooltip
              v-for="action in pluginActionsFor(plugin)"
              :key="action"
              :disabled="!deniedOf(plugin, action)"
              text="You are not allowed to do this"
            >
              <UButton
                :aria-label="`${labelOf(action)} ${plugin.name}`"
                :aria-disabled="deniedOf(plugin, action) ? 'true' : undefined"
                :class="deniedOf(plugin, action) ? 'cursor-not-allowed opacity-75' : undefined"
                :color="action === 'enable' ? 'primary' : 'neutral'"
                :variant="action === 'enable' ? 'solid' : 'outline'"
                :loading="pending.includes(plugin.id) || isPluginBusy(plugin.state)"
                @click="act(plugin, action)"
              >
                {{ labelOf(action) }}
              </UButton>
            </UTooltip>
          </div>
        </UCard>
      </li>
    </ul>

    <PluginLoadFailures v-if="canRead && loaded && loadFailures.length" :failures="loadFailures" />
  </div>
</template>
