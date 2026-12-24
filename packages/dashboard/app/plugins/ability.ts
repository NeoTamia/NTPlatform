import { createMongoAbility } from "@casl/ability";
import { abilitiesPlugin } from "@casl/vue";
import { loadAbilityRules, placeholderAbilitySource, type AppAbility } from "../utils/ability";

export default defineNuxtPlugin({
  name: "ntplatform:ability",
  // Runs after the host's and the other layers' plugins, so their `ntplatform:ability-source`
  // handlers are registered before the source is read.
  enforce: "post",
  async setup(nuxtApp) {
    const context = { source: placeholderAbilitySource };
    await nuxtApp.callHook("ntplatform:ability-source", context);
    const ability = createMongoAbility<AppAbility>(await loadAbilityRules(context.source));
    // Components read it with `useAbility<AppAbility>()`; `ability.update(rules)` re-renders them.
    nuxtApp.vueApp.use(abilitiesPlugin, ability);
    return { provide: { ability } };
  },
});
