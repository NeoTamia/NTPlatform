# @neotamia/ntplatform-dashboard

Nuxt 4 layer with the NTPlatform dashboard: a client-only SPA (`ssr: false`) built on @nuxt/ui 4,
with the app shell (sidebar, header, color mode), the Plugins page and CASL on the front.

## Host

A host app extends the layer, then the dashboard layers of its installed plugins:

```ts
// nuxt.config.ts
import { fileURLToPath } from "node:url";
import { pluginLayers } from "@neotamia/ntplatform-dashboard/layers";

export default defineNuxtConfig({
  extends: [
    "@neotamia/ntplatform-dashboard",
    ...pluginLayers({
      rootDir: fileURLToPath(new URL(".", import.meta.url)),
      pluginsDir: process.env.NTPLATFORM_PLUGINS_DIR,
    }),
  ],
});
```

`pluginLayers` reads the `dependencies` of the host's `package.json`, found like Node finds them
(the host's `node_modules`, then its parents', so isolated and hoisted installs both work), and,
when `pluginsDir` is set, every package in that directory: links to packages and scoped packages
(`@scope/name`) included. It keeps the plugins that declare a dashboard, sorted by plugin id. Two
packages with the same plugin id fail the build, even when one only has a back end.

Layers are resolved at build time: rebuild the dashboard after installing, upgrading or removing a
plugin. The API keeps running meanwhile. Turbo hashes `NTPLATFORM_PLUGINS_DIR`, the web app's files
and the repository's `plugins/` directory; when the plugins directory is elsewhere, build with
`turbo run build --force` after changing its contents.

The browser calls the API at `NUXT_PUBLIC_API_BASE_URL` (default `http://localhost:8080`).

## Plugin layers

A plugin package declares its dashboard in the shared plugin manifest
(`@neotamia/ntplatform-sdk/manifest`), the same field the back-end loader reads:

```json
{
  "ntplatform": { "id": "hello", "plugin": "./src/plugin.ts", "dashboard": "./dashboard" }
}
```

`dashboard` is the directory of a Nuxt layer, inside the package (links included, it may not point
outside it), with a `nuxt.config` file:

```text
dashboard/
  nuxt.config.ts                  export default {};
  app/pages/plugins/<id>/...      the plugin's pages, under /plugins/<id>
```

The `/plugins/<id>` page declares the sidebar entry, shown while the plugin is enabled and the user
may read plugins:

```vue
<script setup lang="ts">
  definePageMeta({ title: "Hello", navigation: { label: "Hello", icon: "i-lucide-hand" } });
</script>
```

Pages get the dashboard layout; `title` sets the header. While the plugin is not enabled, or the
user may not read that plugin, the layout shows a "plugin unavailable" page instead of the
plugin's pages. `apps/web/tests/fixtures/plugins/hello` is a complete example used by the tests.

The `/plugins/<id>` namespace belongs to plugin `<id>` alone. Once `definePageMeta` has set each
page's `path`, `alias` and `name`, the build fails when:

- a plugin route or alias leaves `/plugins/<its id>`;
- any other page enters it, a host page included (Nuxt would otherwise let a host file at
  `pages/plugins/hello/index.vue` silently replace the plugin's);
- two owners use the same route name.

A page belongs to the plugin whose package contains it, whatever nested `package.json` or extended
directory sits in between. Values that `definePageMeta` computes at runtime cannot be seen at
build: the dashboard checks the routes again when it starts and removes those that break the rule.

## Trust

A plugin's dashboard layer is code that runs in the dashboard, like its back end runs in the API:
install only plugins you trust. The page guard catches mistakes; it does not contain hostile code,
which could still register Nuxt plugins, hooks or app config of its own. The API stays the
authority: it checks every request with CASL whatever the dashboard shows.

## Authorization

`useAbility<AppAbility>()` (from `@casl/vue`) returns the CASL ability, with the `Plugin` subject
and the `read`, `enable` and `disable` actions. The dashboard hides or marks (`aria-disabled`) what
the API would deny with 403 `FORBIDDEN`.

The rules come from a source, a placeholder that allows everything until authentication lands. The
host replaces it from one of its Nuxt plugins; a source that fails grants nothing:

```ts
// app/plugins/abilities.ts in the host
import type { AppRule } from "@neotamia/ntplatform-dashboard/ability";

export default defineNuxtPlugin(nuxtApp => {
  const { apiBaseUrl } = useRuntimeConfig().public;
  nuxtApp.hook("ntplatform:ability-source", context => {
    context.source = () => $fetch<AppRule[]>("/api/v1/me/abilities", { baseURL: apiBaseUrl });
  });
});
```

`useNuxtApp().$ability.update(rules)` changes the rules later, for example after signing in.

## API client

`usePluginsApi()` is a typed client for the plugin admin API; every failure is thrown as an
`ApiProblem` carrying the RFC 9457 problem document, and toasts show its title, detail and request
id. It will become an Eden client once the admin API is merged; pages depend only on its interface.

`usePlugins()` holds the statuses for the whole dashboard. Actions are optimistic, and the list is
reloaded after each one; only the latest list response is applied. Requests time out after 10
seconds. The layout polls while a plugin is `enabling`, `migrating` or `waiting`, or failed in a
way the host retries (`interrupted`, `locked`, `pending`, shown as "Will retry"), backing off up to
30 seconds and pausing while the page is hidden or the user may not read plugins. The Plugins page
reloads the list each time it opens, and has a Refresh button.
