import { misplacedRoutes } from "../utils/routes";

// Removes the routes that a runtime `definePageMeta` value moved into or out of a plugin namespace;
// the build already refuses the static ones.
export default defineNuxtPlugin({
  name: "ntplatform:route-guard",
  setup() {
    const router = useRouter();
    for (const { name, reason } of misplacedRoutes(router.getRoutes())) {
      console.error(`ntplatform: route removed, ${reason}`);
      if (name !== undefined && router.hasRoute(name)) router.removeRoute(name);
    }
  },
});
