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

`pluginLayers` reads the `dependencies` of the host's `package.json` (and, when `pluginsDir` is set,
every package in that directory) and keeps the plugins that ship a dashboard layer, sorted by
package name. Layers are resolved at build time: rebuild the dashboard after installing, upgrading
or removing a plugin. The API keeps running meanwhile.

The browser calls the API at `NUXT_PUBLIC_API_BASE_URL` (default `http://localhost:8080`).

## Plugin layers

A plugin package ships a dashboard layer with:

```jsonc
// package.json
{
  "ntplatform": {}, // marks an NTPlatform plugin; shared with the back-end plugin loader
  "exports": {
    "./dashboard": "./dashboard/nuxt.config.ts",
  },
}
```

```text
dashboard/
  nuxt.config.ts                  export default {};
  app/app.config.ts               navigation entry
  app/pages/plugins/<id>/...      the plugin's pages, under /plugins/<id>
```

```ts
// dashboard/app/app.config.ts
export default defineAppConfig({
  ntplatform: {
    plugins: {
      // Keyed by plugin id. `to` defaults to /plugins/<id>.
      hello: { label: "Hello", icon: "i-lucide-hand" },
    },
  },
});
```

Pages get the dashboard layout; `definePageMeta({ title })` sets the header. The dashboard layer
comes first in `extends`, so a plugin layer cannot override the shell or the core pages.
`apps/web/tests/fixtures/plugins/hello` is a complete example used by the tests.

## Authorization

`useAbility<AppAbility>()` (from `@casl/vue`) returns the CASL ability, with the `Plugin` subject
and the `read`, `enable` and `disable` actions. The API stays the authority (403 `FORBIDDEN`); the
dashboard only hides or disables what it would deny.

The rules come from a pluggable source, a placeholder that allows everything until authentication
lands. Another layer replaces it from a Nuxt plugin:

```ts
export default defineNuxtPlugin(nuxtApp => {
  nuxtApp.hook("ntplatform:ability-source", context => {
    context.source = () => $fetch<AppRule[]>("/api/v1/me/abilities");
  });
});
```

`useNuxtApp().$ability.update(rules)` changes the rules later, for example after signing in.

## API client

`usePluginsApi()` is a typed client for the plugin admin API; every failure is thrown as an
`ApiProblem` carrying the RFC 9457 problem document. It will become an Eden client once the admin
API is merged; pages depend only on its interface.
