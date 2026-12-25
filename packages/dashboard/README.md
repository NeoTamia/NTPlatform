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

The browser calls the API at `NUXT_PUBLIC_API_BASE_URL` (default `http://localhost:8080`). Until
authentication lands, `nuxt dev` sends `NUXT_PUBLIC_ADMIN_TOKEN` as a bearer token, so the dashboard
works against the playground host (`apps/api`, which grants everything to its `ADMIN_TOKEN`); give
both the same value. A production build never sends it.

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
user may not read that plugin, a "plugin unavailable" page replaces the plugin's pages, whatever
their layout (`layout: false` included): the gate is `DashboardPage`, around `<NuxtPage />` in
the layer's `app.vue`. A host that replaces `app.vue` keeps `<DashboardPage />` there.
`apps/web/tests/fixtures/plugins/hello` is a complete example used by the tests.

The `/plugins/<id>` namespace belongs to plugin `<id>` alone. Once `definePageMeta` has set each
page's `path`, `alias` and `name`, the build fails when:

- a plugin route or alias leaves `/plugins/<its id>`;
- any other page enters it, a host page included (Nuxt would otherwise let a host file at
  `pages/plugins/hello/index.vue` silently replace the plugin's);
- two owners use the same route name.

A page belongs to the plugin whose package contains it, whatever nested `package.json` or extended
directory sits in between; the lookup stops at the host's directory and at `node_modules`. An
unnamed plugin page gets a reserved name (`ntplatform:<id>:<path>`). Values that `definePageMeta`
computes at runtime cannot be seen at build: the dashboard checks the routes again when it starts,
removes those that break the rule, and stops with an error when a plugin route was renamed at
runtime (it may have replaced another page) or cannot be removed. With `experimental.staticRoutes` the route table is fixed: it only warns.

## Trust

A plugin's dashboard layer is code that runs in the dashboard, like its back end runs in the API:
install only plugins you trust. The page guard and the activation gate catch mistakes; they do not
contain deliberate code, which has other ways in:

- a page file outside the plugin's package (a layer may extend any directory) is treated as a
  host page: it may add routes anywhere outside the plugin namespaces;
- Nuxt modules, global route middleware, `app/router.options.ts` and the `app:resolve` hook can
  change routes, pages or the app itself after the guard ran;
- Nuxt plugins, runtime hooks (`ntplatform:ability-source` included) and app config apply to the
  whole dashboard.

The API stays the authority: it checks every request with CASL whatever the dashboard shows.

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

`usePluginsApi()` is the plugin admin API client the pages depend on. It is built on the Eden
client of `@neotamia/ntplatform-api-client`, typed from the host's routes in
`@neotamia/ntplatform-http`: a route whose answer changes type fails the dashboard's type check.
Answers are still checked at runtime against the Effect schemas of `@neotamia/ntplatform-contracts`,
because the dashboard and the host are deployed apart; one that does not match is an
`INVALID_RESPONSE`. Every failure is thrown as an `ApiProblem` carrying the RFC 9457 problem
document, and toasts show its title, detail and request id. A request that gets no response is a
`NETWORK_ERROR`. `NUXT_PUBLIC_API_BASE_URL` is an absolute URL with a scheme, or a path (`/api`, or
empty for the page's own origin), which is resolved against the page's origin.

`usePlugins()` holds the statuses for the whole dashboard. Actions are optimistic, and the list is
reloaded after each one; only the latest list response is applied. Requests time out after 10
seconds and are not retried. `DashboardPage` polls while a plugin is `enabling`, `migrating` or
`waiting`, or failed for a reason the host retries on its own (`interrupted`, `locked`, `pending`),
backing off up to 30 seconds and pausing while the page is hidden or the user may not read plugins.
Such a failure is shown as "Retried automatically", with both Enable and Disable. That label
assumes a host that runs the core's `retryFailedPlugins` (or `PluginRetryLayer`), as `apps/api`
does: it tries the plugin again after 30 seconds, then waits longer after each failure. A host
without it retries these plugins only at its next start (`enableAll`), and the label is then
wrong for it. The Plugins
page reloads the list each time it opens, and has a Refresh button.

An enabled plugin lists the API versions it mounted (`v1`, `v2`...) under its id, from the status's
`versions`. A neutral badge is a live version. A light orange badge is a version deprecated from a
later date, an orange one a deprecated version (with its sunset date when it has one), and a red one
a version past its sunset, which the host answers with 410 Gone. A badge links to the version's
deprecation or sunset page when the plugin gives one (http and https URLs only).
