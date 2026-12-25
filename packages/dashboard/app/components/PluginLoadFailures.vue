<script setup lang="ts">
  import { loadErrorLabel, type PluginLoadFailure } from "../utils/plugins";

  defineProps<{ failures: readonly PluginLoadFailure[] }>();

  // The host's clock wrote the date: shown in the reader's time zone, as a moment of their day.
  const moment = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });
  const sinceOf = (failure: PluginLoadFailure) => {
    const time = Date.parse(failure.since);
    return Number.isNaN(time) ? undefined : moment.format(time);
  };
  const sourceOf = ({ source }: PluginLoadFailure) =>
    source === "directory" ? "Plugins directory" : source === "dependency" ? "Host dependency" : "Installed by path";
</script>

<!-- Rows hold no state, and two packages may share a name (`notes` installed from two paths): the
     position keeps the keys unique. -->
<template>
  <section class="flex flex-col gap-2" aria-labelledby="plugin-load-failures-title" data-testid="plugin-load-failures">
    <div class="flex flex-col gap-0.5">
      <h2 id="plugin-load-failures-title" class="text-sm font-medium text-highlighted">Packages not loaded</h2>
      <p class="text-xs text-muted">
        The last time the host tried to load these packages, it failed. The files may have changed since: the host tries
        again when it restarts, and on its own if it watches the plugins directory.
      </p>
    </div>
    <ul class="flex flex-col divide-y divide-default rounded-md border border-default">
      <li
        v-for="(failure, index) in failures"
        :key="`${index}:${failure.source}:${failure.package}`"
        class="flex flex-col gap-1 px-4 py-3"
        :data-package="failure.package"
      >
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-mono text-sm text-highlighted break-all">{{ failure.package }}</span>
          <!-- An installed package keeps its plugin in the list above: a warning, not a missing plugin. -->
          <UBadge :color="failure.installed ? 'warning' : 'error'" variant="subtle" data-testid="plugin-load-error">
            {{ loadErrorLabel(failure.error) }}
          </UBadge>
        </div>
        <p class="text-sm break-words text-toned" data-testid="plugin-load-message">{{ failure.message }}</p>
        <p v-if="failure.installed" class="text-xs text-toned" data-testid="plugin-load-upgrade">
          Its new files did not load: the plugin itself is still installed, see the list above.
        </p>
        <p class="text-xs text-muted">
          <span>{{ sourceOf(failure) }}</span>
          <template v-if="failure.pluginId && failure.pluginId !== failure.package">
            · declares <span class="font-mono">{{ failure.pluginId }}</span>
          </template>
          <template v-if="sinceOf(failure)">
            · failing since <time :datetime="failure.since">{{ sinceOf(failure) }}</time>
          </template>
        </p>
      </li>
    </ul>
  </section>
</template>
