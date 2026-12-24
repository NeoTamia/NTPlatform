import type { AbilitySource } from "../utils/ability";

/** Sidebar entry a plugin declares on its /plugins/<id> page, with `definePageMeta`. */
export interface PluginNavigationEntry {
  readonly label: string;
  /** Iconify name, for example `i-lucide-puzzle`. */
  readonly icon?: string;
}

export interface NTPlatformAppConfig {
  /** Product name shown in the sidebar and the window title. */
  readonly title: string;
}

declare module "nuxt/schema" {
  interface AppConfigInput {
    ntplatform?: Partial<NTPlatformAppConfig>;
  }
  interface AppConfig {
    ntplatform: NTPlatformAppConfig;
  }
}

declare module "#app" {
  interface PageMeta {
    /** Title shown in the dashboard header. */
    title?: string;
    /** On a plugin's /plugins/<id> page: its sidebar entry, shown while the plugin is enabled. */
    navigation?: PluginNavigationEntry;
  }
  interface RuntimeNuxtHooks {
    /** Lets the host replace where the CASL rules come from by setting `context.source`. */
    "ntplatform:ability-source": (context: { source: AbilitySource }) => void | Promise<void>;
  }
}
