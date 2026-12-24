// Runtime half of the plugin page guard (src/pages.ts): `definePageMeta` values computed at
// runtime only exist in the browser. Kept free of Nuxt globals so it can be unit tested on its own.

/** Meta key holding the id of the plugin that owns a route, stamped at build time. */
export const OWNER_META_KEY = "ntplatformPlugin";

/** Meta key holding the name a plugin route had at build time. */
export const NAME_META_KEY = "ntplatformName";

/** The parts of a vue-router record the check reads. */
export interface CheckedRoute {
  readonly path: string;
  readonly name?: string | symbol | null | undefined;
  readonly meta: Readonly<Record<PropertyKey, unknown>>;
  readonly aliasOf?: CheckedRoute | undefined;
}

export interface RouteProblem {
  /** Name of the record to remove (the original record, for an alias). */
  readonly name: string | symbol | undefined;
  readonly reason: string;
  /**
   * A plugin route renamed at runtime. Removing it cannot help: a route that took the name of
   * another one has already replaced it in the router.
   */
  readonly renamed: boolean;
}

/** Routes, aliases included, that leave or enter a plugin namespace, or got a runtime name. */
export function routeProblems(routes: readonly CheckedRoute[]): RouteProblem[] {
  return routes.flatMap((route): RouteProblem[] => {
    const owner = typeof route.meta[OWNER_META_KEY] === "string" ? route.meta[OWNER_META_KEY] : undefined;
    const record = route.aliasOf ?? route;
    const name = record.name ?? undefined;
    const built = route.meta[NAME_META_KEY];
    if (owner !== undefined && route.aliasOf === undefined && typeof built === "string" && name !== built) {
      return [
        { name, renamed: true, reason: `a route of plugin "${owner}" was renamed at runtime to ${String(name)}` },
      ];
    }
    const namespace = /^\/plugins\/([^/]+)/.exec(route.path)?.[1];
    if (namespace === owner) return [];
    const who = owner === undefined ? "a host route" : `a route of plugin "${owner}"`;
    const where = owner === undefined ? "inside a plugin namespace" : "outside its namespace";
    return [{ name, renamed: false, reason: `${route.path} is ${who}, ${where}` }];
  });
}

/** The parts of the router `enforcePluginRoutes` uses. `removeRoute` is absent with static routes. */
export interface GuardedRouter {
  getRoutes(): readonly CheckedRoute[];
  hasRoute(name: string | symbol): boolean;
}

/**
 * Removes the routes `routeProblems` reports. Throws for a route renamed at runtime or one that
 * stays after its removal: it may have replaced another page. With `experimental.staticRoutes`
 * the route table is fixed (`removeRoute` is gone from the type and throws): it only warns.
 */
export function enforcePluginRoutes(router: GuardedRouter, log: Pick<Console, "error" | "warn"> = console): void {
  const removeRoute: unknown = Reflect.get(router, "removeRoute");
  for (const { name, reason, renamed } of routeProblems(router.getRoutes())) {
    if (renamed) throw new Error(`ntplatform: ${reason}`);
    if (typeof removeRoute !== "function") {
      log.warn(`ntplatform: ${reason}, but the route table is static and the route stays`);
      continue;
    }
    if (name === undefined) throw new Error(`ntplatform: ${reason}, and it has no name to remove it by`);
    try {
      Reflect.apply(removeRoute, router, [name]);
    } catch {
      log.warn(`ntplatform: ${reason}, but the route table is static and the route stays`);
      continue;
    }
    if (router.hasRoute(name)) throw new Error(`ntplatform: ${reason}, and it could not be removed`);
    log.error(`ntplatform: route removed, ${reason}`);
  }
}
