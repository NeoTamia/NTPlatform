import { createHostClient } from "@neotamia/ntplatform-api-client";
import { absoluteBaseURL, adminClientCredentials } from "../utils/admin";
import {
  isPluginLoadFailureList,
  isPluginStatus,
  isPluginStatusList,
  type PluginAction,
  type PluginLoadFailure,
  type PluginStatus,
} from "../utils/plugins";
import { ApiProblem, failedRequestProblem, invalidResponseProblem, toProblem } from "../utils/problem";

/** Typed client for the plugin admin API. Every failure is thrown as an `ApiProblem`. */
export interface PluginsApi {
  list(): Promise<readonly PluginStatus[]>;
  get(id: string): Promise<PluginStatus>;
  /** Resolves with the new status; a failed enable resolves with `state: "failed"`. */
  run(id: string, action: PluginAction): Promise<PluginStatus>;
  /** The packages the host could not load: they never became plugins, so `list` does not show them. */
  loadFailures(): Promise<readonly PluginLoadFailure[]>;
}

/** A request the API does not answer within this delay fails, instead of leaving the page waiting. */
export const API_TIMEOUT_MS = 10_000;

/** What an Eden call resolves with, as far as the dashboard reads it. */
interface EdenResult<T> {
  readonly data: T | null;
  readonly error: unknown;
  readonly status: number;
  /** Undefined when no response arrived: a network error or the timeout. */
  readonly response: Response | undefined;
}

/**
 * The success body, checked against the contract, or an `ApiProblem`. Eden types the body from the
 * host's routes, and `NoInfer` keeps that type: a route whose answer no longer matches the guard's
 * type fails to compile. The check catches a host deployed with another version of the contract.
 */
async function answerOf<T>(request: Promise<EdenResult<NoInfer<T>>>, valid: (body: unknown) => body is T): Promise<T> {
  let result: EdenResult<T>;
  try {
    result = await request;
  } catch (error) {
    throw new ApiProblem(toProblem(error));
  }
  if (result.error !== null) throw new ApiProblem(failedRequestProblem(result));
  if (!valid(result.data)) throw new ApiProblem(invalidResponseProblem(result.status));
  return result.data;
}

export function usePluginsApi(): PluginsApi {
  const config = useRuntimeConfig().public;
  // `adminToken` is declared in development only: a production build has no such key.
  const adminToken = "adminToken" in config && typeof config.adminToken === "string" ? config.adminToken : "";
  // Eden never retries: the dashboard reports the first failure.
  const client = createHostClient(absoluteBaseURL(config.apiBaseUrl, useRequestURL().origin), {
    ...adminClientCredentials(useAppConfig().ntplatform.auth, adminToken, import.meta.dev),
    timeoutMs: API_TIMEOUT_MS,
  });
  const plugins = client.api.v1.plugins;

  return {
    list: () => answerOf(plugins.get(), isPluginStatusList),
    get: id => answerOf(plugins({ id }).get(), isPluginStatus),
    run: (id, action) => answerOf(plugins({ id })[action].post(), isPluginStatus),
    loadFailures: () => answerOf(client.api.v1["plugin-load-failures"].get(), isPluginLoadFailureList),
  };
}
