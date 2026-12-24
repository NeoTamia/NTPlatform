import { isPluginStatus, type PluginAction, type PluginStatus } from "../utils/plugins";
import { adminRequestHeaders } from "../utils/admin";
import { ApiProblem, invalidResponseProblem, toProblem } from "../utils/problem";

/** Typed client for the plugin admin API. Every failure is thrown as an `ApiProblem`. */
export interface PluginsApi {
  list(): Promise<PluginStatus[]>;
  get(id: string): Promise<PluginStatus>;
  /** Resolves with the new status; a failed enable resolves with `state: "failed"`. */
  run(id: string, action: PluginAction): Promise<PluginStatus>;
}

/** A request the API does not answer within this delay fails, instead of leaving the page waiting. */
export const API_TIMEOUT_MS = 10_000;

const pluginPath = (id: string) => `/api/v1/plugins/${encodeURIComponent(id)}`;

// TODO(admin-api): once the admin API merges, build this client with an Eden treaty typed from the
// API app, and drop the hand-written guards. The `PluginsApi` interface is what pages depend on.
export function usePluginsApi(): PluginsApi {
  const config = useRuntimeConfig().public;
  const baseURL = config.apiBaseUrl;
  // `adminToken` is declared in development only: a production build has no such key.
  const adminToken = "adminToken" in config && typeof config.adminToken === "string" ? config.adminToken : "";
  const headers = adminRequestHeaders(adminToken, import.meta.dev);

  const request = async (path: string, method: "GET" | "POST"): Promise<unknown> => {
    try {
      return await $fetch<unknown>(path, {
        baseURL,
        method,
        timeout: API_TIMEOUT_MS,
        // ofetch retries a failed GET once by default: the dashboard reports the first failure.
        retry: 0,
        headers,
      });
    } catch (error) {
      throw new ApiProblem(toProblem(error));
    }
  };

  const status = async (path: string, method: "GET" | "POST"): Promise<PluginStatus> => {
    const body = await request(path, method);
    if (!isPluginStatus(body)) throw new ApiProblem(invalidResponseProblem(200));
    return body;
  };

  return {
    async list() {
      const body = await request("/api/v1/plugins", "GET");
      if (!Array.isArray(body) || !body.every(isPluginStatus)) throw new ApiProblem(invalidResponseProblem(200));
      return body;
    },
    get: id => status(pluginPath(id), "GET"),
    run: (id, action) => status(`${pluginPath(id)}/${action}`, "POST"),
  };
}
