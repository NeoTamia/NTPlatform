import type { AbilitySource } from "../utils/ability";

/** Navigation entry a plugin layer adds to the sidebar, under `ntplatform.plugins.<plugin id>`. */
export interface PluginNavigationEntry {
  readonly label: string;
  /** Iconify name, for example `i-lucide-puzzle`. */
  readonly icon?: string;
  /** Defaults to `/plugins/<plugin id>`. */
  readonly to?: string;
}

export interface NTPlatformAppConfig {
  /** Product name shown in the sidebar. */
  readonly title: string;
  readonly plugins: Readonly<Record<string, PluginNavigationEntry>>;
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
  }
  interface RuntimeNuxtHooks {
    /** Lets a layer replace where the CASL rules come from by setting `context.source`. */
    "ntplatform:ability-source": (context: { source: AbilitySource }) => void | Promise<void>;
  }
}
