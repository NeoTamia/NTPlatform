import { fileURLToPath } from "node:url";
import { pluginLayers } from "@neotamia/ntplatform-dashboard/layers";

export default defineNuxtConfig({
  // The dashboard layer first, so it takes precedence over the plugin layers found among this app's
  // dependencies (and in NTPLATFORM_PLUGINS_DIR when set). Rebuild the app after changing plugins.
  extends: [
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
  typescript: { strict: true, typeCheck: false },
});
