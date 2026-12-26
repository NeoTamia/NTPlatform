import type { RuntimeNuxtHooks } from "#app";

/** The rules the dashboard's ability expects from its source. */
type AbilityRules = Awaited<ReturnType<Parameters<RuntimeNuxtHooks["ntplatform:ability-source"]>[0]["source"]>>;

// The rights of the signed-in user replace the dashboard's placeholder: the dashboard's ability
// plugin (`enforce: "post"`) reads them from the source this plugin sets.
export default defineNuxtPlugin({
  name: "ntplatform:auth-session",
  setup(nuxtApp) {
    nuxtApp.hook("ntplatform:ability-source", context => {
      // The API sends the rules CASL built the caller's ability from; `isSessionAnswer` checked
      // that each one is an object, and CASL checks the rest.
      context.source = async () => (await useAuthSession().ensureLoaded()) as unknown as AbilityRules;
    });
  },
});
