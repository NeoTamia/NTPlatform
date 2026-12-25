import type { Ref } from "vue";
import type { PluginLoadFailure } from "../utils/plugins";

export interface PluginLoadFailuresState {
  /** The packages the host could not load, oldest failure first. */
  readonly failures: Readonly<Ref<readonly PluginLoadFailure[]>>;
  /** Fetches the list. Only the latest call updates it. */
  load(): Promise<void>;
}

/**
 * The packages the host could not load, for the Plugins page. They are secondary to the plugins:
 * a request that fails (a host older than the route, a caller who may read only some plugins, the
 * API unreachable, which the plugin list reports already) shows nothing rather than an error.
 */
export function usePluginLoadFailures(): PluginLoadFailuresState {
  const api = usePluginsApi();
  const failures = useState<readonly PluginLoadFailure[]>("ntplatform:plugin-load-failures", () => []);
  const sequence = useState("ntplatform:plugin-load-failures:sequence", () => 0);

  const load = async (): Promise<void> => {
    sequence.value += 1;
    const request = sequence.value;
    let next: readonly PluginLoadFailure[] = [];
    try {
      next = await api.loadFailures();
    } catch {
      // Silent on purpose, see above: the section disappears.
    }
    if (request === sequence.value) failures.value = next;
  };

  return { failures, load };
}
