// Runtime half of the plugin page guard (src/pages.ts): `definePageMeta` values computed at
// runtime only exist in the browser. Kept free of Nuxt globals so it can be unit tested on its own.

/** Meta key holding the id of the plugin that owns a route, stamped at build time. */
export const OWNER_META_KEY = "ntplatformPlugin";

/** The parts of a vue-router record the check reads. */
export interface CheckedRoute {
  readonly path: string;
  readonly name?: string | symbol | null | undefined;
  readonly meta: Readonly<Record<PropertyKey, unknown>>;
  readonly aliasOf?: CheckedRoute | undefined;
}

export interface MisplacedRoute {
  /** Name of the record to remove (the original record, for an alias). */
  readonly name: string | symbol | undefined;
  readonly reason: string;
}

/** Routes, aliases included, that leave or enter a plugin namespace they do not own. */
export function misplacedRoutes(routes: readonly CheckedRoute[]): MisplacedRoute[] {
  return routes.flatMap(route => {
    const owner = typeof route.meta[OWNER_META_KEY] === "string" ? route.meta[OWNER_META_KEY] : undefined;
    const namespace = /^\/plugins\/([^/]+)/.exec(route.path)?.[1];
    if (namespace === owner) return [];
    const name = (route.aliasOf ?? route).name ?? undefined;
    const who = owner === undefined ? "a host route" : `a route of plugin "${owner}"`;
    return [
      {
        name,
        reason: `${route.path} is ${who}, ${owner === undefined ? "inside a plugin namespace" : "outside its namespace"}`,
      },
    ];
  });
}
