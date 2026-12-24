// Build-time guard on the routes of plugin layers. Nuxt merges the pages of every layer, and a
// higher-priority layer silently wins a collision: without this guard, a plugin could replace the
// core pages or another plugin's pages. Each plugin may only add routes under /plugins/<its id>.
//
// This guards against mistakes, not hostile code: a plugin layer runs in the dashboard like any
// other code the host chose to install (see README.md, "Trust").
import { dirname, join, resolve } from "node:path";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { declaresPlugin, decodePluginPackageSync } from "@neotamia/ntplatform-sdk/manifest";
import { isInside, PluginLayerError } from "./layers";

/** The parts of Nuxt's `NuxtPage` the guard reads. */
export interface GuardedPage {
  readonly path: string;
  readonly file?: string | undefined;
  readonly children?: readonly GuardedPage[] | undefined;
}

/** Id of the plugin whose dashboard layer contains `file`, or undefined for host and core pages. */
export function pluginOwnerOf(file: string): string | undefined {
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const manifestPath = join(dir, "package.json");
    if (existsSync(manifestPath)) {
      const json: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
      if (!declaresPlugin(json)) return undefined;
      const { id, dashboard } = decodePluginPackageSync(json).ntplatform;
      if (dashboard === undefined) return undefined;
      const layerDir = resolve(dir, dashboard);
      return existsSync(layerDir) && isInside(realpathSync(layerDir), realpathSync(file)) ? id : undefined;
    }
    if (dirname(dir) === dir) return undefined;
  }
}

/** Route path of a page: Nuxt gives nested pages a path relative to their parent. */
const fullPath = (parent: string, child: string): string => {
  if (child.startsWith("/")) return child;
  if (child === "") return parent;
  return `${parent === "/" ? "" : parent}/${child}`;
};

/** Throws when a plugin page leaves /plugins/<id> or two owners claim the same route. */
export function guardPluginPages(
  pages: readonly GuardedPage[],
  ownerOf: (file: string) => string | undefined = pluginOwnerOf
): void {
  const owners = new Map<string, string>();
  const visit = (page: GuardedPage, parent: string) => {
    const path = fullPath(parent, page.path);
    if (page.file !== undefined) {
      const owner = ownerOf(page.file);
      if (owner !== undefined && path !== `/plugins/${owner}` && !path.startsWith(`/plugins/${owner}/`)) {
        throw new PluginLayerError(`Plugin "${owner}" adds the page ${path}, outside /plugins/${owner}`);
      }
      // An index child shares its parent's path: that is nesting, not a collision.
      if (page.path !== "") {
        const label = owner === undefined ? "the host" : `plugin "${owner}"`;
        const existing = owners.get(path);
        if (existing !== undefined && existing !== label) {
          throw new PluginLayerError(`Both ${existing} and ${label} add the page ${path}`);
        }
        owners.set(path, label);
      }
    }
    for (const child of page.children ?? []) visit(child, path);
  };
  for (const page of pages) visit(page, "");
}
