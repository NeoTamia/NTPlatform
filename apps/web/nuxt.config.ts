import { fileURLToPath } from "node:url";
import { pluginLayers } from "@neotamia/ntplatform-dashboard/layers";

/**
 * The dashboard's side of the API's authentication backend, chosen at build time with the API's
 * `AUTH_BACKEND`. Better Auth's layer is named only when chosen: a token build never resolves it.
 */
const authLayers =
  process.env.AUTH_BACKEND === "better-auth" ? ["@neotamia/ntplatform-auth-better-auth/dashboard"] : [];

export default defineNuxtConfig({
  // The authentication layer first (its sign-in page and account take precedence), then the
  // dashboard layer, so it takes precedence over the plugin layers found among this app's
  // dependencies (and in NTPLATFORM_PLUGINS_DIR when set). Rebuild the app after changing plugins.
  extends: [
    ...authLayers,
    "@neotamia/ntplatform-dashboard",
    ...pluginLayers({
      rootDir: fileURLToPath(new URL(".", import.meta.url)),
      pluginsDir: process.env.NTPLATFORM_PLUGINS_DIR,
    }),
  ],
  compatibilityDate: "2026-08-23",
  nitro: { preset: "bun" },
  routeRules: {
    "/**": {
      headers: {
        "Cross-Origin-Opener-Policy": "same-origin",
        "Permissions-Policy": "camera=(), geolocation=(), microphone=()",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
      },
    },
  },
  typescript: {
    strict: true,
    typeCheck: false,
    // Layers from packages without Vue of their own (the authentication layer: its package is a
    // server package, on TypeScript 7) type check against the app's Vue, as Vite builds them.
    tsConfig: { compilerOptions: { paths: { vue: ["../node_modules/vue"], "vue/*": ["../node_modules/vue/*"] } } },
  },
});
