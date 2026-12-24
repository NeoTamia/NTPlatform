import { fileURLToPath } from "node:url";
import { cachedOwnerOf, guardPluginPages } from "./src/pages";

// Nuxt layer: a host app extends it to get the dashboard shell and the plugin admin pages. Paths
// resolve against this file because `~` points at the host's source directory, not the layer's.
const local = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineNuxtConfig({
  compatibilityDate: "2026-08-23",
  // The dashboard is a client-only SPA: Nitro only serves the shell and its assets.
  ssr: false,
  modules: [
    "@nuxt/ui",
    // The /plugins/<id> namespace belongs to plugin <id> alone. Runs once `definePageMeta` has set
    // each page's path, alias and name; the host's directory bounds the owner lookup.
    (_options, nuxt) => {
      nuxt.hook("pages:resolved", pages => guardPluginPages(pages, cachedOwnerOf(nuxt.options.rootDir)));
    },
  ],
  css: [local("./app/assets/css/main.css")],
  devtools: { enabled: false },
  // Icons never come from the Iconify API: the ones the sources use are bundled into the SPA, and
  // the host's Nitro server serves any other Lucide icon (a plugin's navigation icon, for example).
  icon: {
    provider: "server",
    fallbackToApi: false,
    clientBundle: { scan: true },
    serverBundle: { collections: ["lucide"] },
  },
  runtimeConfig: {
    public: {
      // Overridden at runtime with NUXT_PUBLIC_API_BASE_URL.
      apiBaseUrl: "http://localhost:8080",
    },
  },
  // Development only, until authentication lands: the bearer token of a playground host
  // (NUXT_PUBLIC_ADMIN_TOKEN). Public runtime config is written into the page, so the key must not
  // exist in a production build: Nuxt only maps an environment variable onto a declared key.
  $development: {
    runtimeConfig: { public: { adminToken: "" } },
  },
  // Nuxt UI downloads web fonts at build time by default; the system stack keeps builds offline.
  ui: { fonts: false },
  // Type checking runs in `bun run typecheck` (bun check + @vue/content-mapper): Nuxt's built-in
  // checker uses vue-tsc, which cannot run on TypeScript 7.
  typescript: { strict: true, typeCheck: false },
});
