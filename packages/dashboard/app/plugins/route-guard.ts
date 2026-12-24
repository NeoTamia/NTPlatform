import { enforcePluginRoutes } from "../utils/routes";

// Removes the routes that a runtime `definePageMeta` value moved into or out of a plugin namespace;
// the build already refuses the static ones.
export default defineNuxtPlugin({
  name: "ntplatform:route-guard",
  setup() {
    enforcePluginRoutes(useRouter());
  },
});
