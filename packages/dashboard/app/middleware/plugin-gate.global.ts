import { pluginIdOfPath } from "../utils/plugins";

// Plugin pages need the plugin statuses: the layout shows a "plugin unavailable" page instead of a
// plugin page while that plugin is not enabled (see `usePluginGate`).
export default defineNuxtRouteMiddleware(async to => {
  if (pluginIdOfPath(to.path) === undefined) return;
  if (!useNuxtApp().$ability.can("read", "Plugin")) return;
  await usePlugins().ensureLoaded();
});
