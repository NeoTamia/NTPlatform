// Build-time guard on the routes of plugin layers. Nuxt merges the pages of every layer, and a
// higher-priority layer silently wins a collision: without this guard, a plugin could replace the
// core pages or another plugin's pages. The /plugins/<id> namespace belongs to plugin <id>: its
// pages must stay inside it, and no other page (host, core or other plugin) may enter it.
//
// It runs on `pages:resolved`, once `definePageMeta` has set `path`, `alias` and `name`. Values that
// `definePageMeta` computes at runtime are checked again in the browser (app/plugins/route-guard.ts),
// using the owner and the name this guard stamps on each plugin page (`meta.ntplatformPlugin`,
// `meta.ntplatformName`); an unnamed plugin page gets a reserved name, so the browser can always
// remove it.
//
// This guards against mistakes, not hostile code: a plugin layer runs in the dashboard like any
// other code the host chose to install (see README.md, "Trust").
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { declaresPlugin, decodePluginPackageSync } from "@neotamia/ntplatform-sdk/manifest";
import { NAME_META_KEY, OWNER_META_KEY } from "../app/utils/routes";
import { PluginLayerError } from "./layers";

/** The parts of Nuxt's `NuxtPage` the guard reads, and `meta`, where it stamps the owner. */
export interface GuardedPage {
  readonly path: string;
  name?: string | undefined;
  readonly alias?: string | readonly string[] | undefined;
  readonly file?: string | undefined;
  meta?: Record<PropertyKey, unknown> | undefined;
  readonly children?: readonly GuardedPage[] | undefined;
}

export interface OwnerOptions {
  /** The host's directory: the walk stops there, so a host inside a plugin's repository stays the host. */
  readonly rootDir?: string | undefined;
  readonly cache?: Map<string, string | undefined>;
}

const readOwner = (manifestPath: string): string | undefined => {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new PluginLayerError(
      `${manifestPath} cannot be read: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (!declaresPlugin(json)) return undefined;
  try {
    return decodePluginPackageSync(json).ntplatform.id;
  } catch (error) {
    throw new PluginLayerError(
      `${manifestPath} has an invalid "ntplatform" field: ${error instanceof Error ? error.message : String(error)}`
    );
  }
};

/**
 * Id of the plugin whose package contains `file`, or undefined for host and core pages. Walks up to
 * the nearest package.json that declares a plugin, so a nested package.json without one (the Nuxt
 * layer starter creates one) or a directory the layer extends inside its package still counts. The
 * walk stops at the host's directory (a playground host inside a plugin's repository) and at a
 * `node_modules` directory (a package never owns what contains it).
 */
export function pluginOwnerOf(file: string, { rootDir, cache = new Map() }: OwnerOptions = {}): string | undefined {
  const host = rootDir !== undefined && existsSync(rootDir) ? realpathSync(rootDir) : undefined;
  const visited: string[] = [];
  let owner: string | undefined;
  for (let dir = dirname(file); dir !== host && basename(dir) !== "node_modules"; dir = dirname(dir)) {
    if (cache.has(dir)) {
      owner = cache.get(dir);
      break;
    }
    visited.push(dir);
    const manifestPath = join(dir, "package.json");
    if (existsSync(manifestPath)) {
      owner = readOwner(manifestPath);
      if (owner !== undefined) break;
    }
    if (dirname(dir) === dir) break;
  }
  for (const dir of visited) cache.set(dir, owner);
  return owner;
}

/** `pluginOwnerOf` with a cache shared by its calls. */
export const cachedOwnerOf = (rootDir?: string): ((file: string) => string | undefined) => {
  const cache = new Map<string, string | undefined>();
  return file => pluginOwnerOf(file, { rootDir, cache });
};

/** Route path of a page or alias: Nuxt makes nested paths relative to their parent. */
const fullPath = (parent: string, child: string): string => {
  if (child.startsWith("/")) return child;
  if (child === "") return parent;
  return `${parent === "/" ? "" : parent}/${child}`;
};

/** Plugin id of a path under /plugins/<id>, or undefined outside the plugin namespace. */
const namespaceOf = (path: string): string | undefined => /^\/plugins\/([^/]+)/.exec(path)?.[1];

/** Whether a page of `owner` (a plugin id, or undefined for the host) may live at `path`. */
export const allowedAt = (path: string, owner: string | undefined): boolean => namespaceOf(path) === owner;

const describeOwner = (owner: string | undefined) => (owner === undefined ? "the host" : `plugin "${owner}"`);

/** Records that `owner` uses `key`, and throws when another owner already does. */
const claim = (table: Map<string, string | undefined>, key: string, owner: string | undefined, kind: string) => {
  if (table.has(key) && table.get(key) !== owner) {
    throw new PluginLayerError(
      `Both ${describeOwner(table.get(key))} and ${describeOwner(owner)} add the ${kind} ${key}`
    );
  }
  table.set(key, owner);
};

/**
 * Throws when a page leaves or enters a plugin namespace it does not own, or when two owners
 * claim the same route name. Stamps the owner on every plugin page.
 */
export function guardPluginPages(
  pages: readonly GuardedPage[],
  ownerOf: (file: string) => string | undefined = cachedOwnerOf()
): void {
  const names = new Map<string, string | undefined>();

  const visit = (page: GuardedPage, parent: string, inherited: string | undefined) => {
    const owner = page.file === undefined ? inherited : ownerOf(page.file);
    const path = fullPath(parent, page.path);
    const aliases = (typeof page.alias === "string" ? [page.alias] : (page.alias ?? [])).map(alias =>
      fullPath(parent, alias)
    );
    for (const route of [path, ...aliases]) {
      if (!allowedAt(route, owner)) {
        const where =
          owner === undefined ? "inside /plugins/<id>, which belongs to that plugin" : `outside /plugins/${owner}`;
        throw new PluginLayerError(`${describeOwner(owner)} adds the route ${route}, ${where}`);
      }
    }
    // No path table is needed: each namespace has a single owner, so two owners cannot share a
    // path. Names are global, though.
    // Nuxt leaves a parent page unnamed when it has an index child: the browser could not remove
    // it by name, so a plugin page always gets one.
    if (owner !== undefined && page.name === undefined) page.name = `ntplatform:${owner}:${path}`;
    if (page.name !== undefined) claim(names, page.name, owner, "route name");
    if (owner !== undefined) page.meta = { ...page.meta, [OWNER_META_KEY]: owner, [NAME_META_KEY]: page.name };
    for (const child of page.children ?? []) visit(child, path, owner);
  };
  for (const page of pages) visit(page, "", undefined);
}
