// Build-time discovery of the dashboard layers that installed plugins ship. A host calls it from its
// nuxt.config.ts and passes the result to `extends`, so installing a plugin package (then rebuilding
// the dashboard) is enough to get its pages and navigation entry.
//
// A package ships a dashboard layer when its package.json declares the shared plugin manifest
// (`@neotamia/ntplatform-sdk/manifest`) with a `dashboard` entry: the directory of a Nuxt layer,
// relative to the package and inside it.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { declaresPlugin, decodePluginPackageSync } from "@neotamia/ntplatform-sdk/manifest";

export interface PluginLayerOptions {
  /** The host's directory: the `dependencies` of its package.json are the installed plugins. */
  readonly rootDir: string;
  /** Optional directory of plugin packages, one per subdirectory, outside the dependencies. */
  readonly pluginsDir?: string | undefined;
}

export interface PluginLayer {
  /** Plugin id, from the manifest. Its pages live under /plugins/<id>. */
  readonly id: string;
  /** Package directory (real path). */
  readonly packageDir: string;
  /** Package name, or the directory when the package has none. */
  readonly name: string;
  /** Layer directory (real path), as Nuxt's `extends` expects it. */
  readonly dir: string;
}

export class PluginLayerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginLayerError";
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const NUXT_CONFIGS = ["nuxt.config.ts", "nuxt.config.mts", "nuxt.config.js", "nuxt.config.mjs"];

function readJson(path: string): unknown {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new PluginLayerError(`Cannot read ${path}. Run \`bun install\`?`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new PluginLayerError(`${path} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Whether `child` is `parent` or inside it. Both must be real paths. */
export const isInside = (parent: string, child: string): boolean => {
  const path = relative(parent, child);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
};

interface PluginPackage {
  readonly id: string;
  readonly name: string;
  /** Real path. */
  readonly packageDir: string;
  readonly dashboard?: string | undefined;
}

/** The plugin a package declares, or undefined when it declares none. */
function readPluginPackage(packageDir: string): PluginPackage | undefined {
  const root = realpathSync(packageDir);
  const manifestPath = join(root, "package.json");
  const json = readJson(manifestPath);
  if (!declaresPlugin(json)) return undefined;
  let manifest: ReturnType<typeof decodePluginPackageSync>;
  try {
    manifest = decodePluginPackageSync(json);
  } catch (error) {
    throw new PluginLayerError(
      `${manifestPath} has an invalid "ntplatform" field: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  const { id, dashboard } = manifest.ntplatform;
  return { id, name: manifest.name ?? root, packageDir: root, dashboard };
}

function layerOf({ id, name, packageDir, dashboard }: PluginPackage): PluginLayer | undefined {
  if (dashboard === undefined) return undefined;
  const target = resolve(packageDir, dashboard);
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new PluginLayerError(`${name} declares the dashboard ${dashboard}, which is not a directory`);
  }
  // The schema refuses `..`, but not links: resolve them before checking the layer stays inside.
  const dir = realpathSync(target);
  if (!isInside(packageDir, dir)) {
    throw new PluginLayerError(`${name} declares the dashboard ${dashboard}, which is outside the package`);
  }
  if (!NUXT_CONFIGS.some(config => existsSync(join(dir, config)))) {
    throw new PluginLayerError(`${name} declares the dashboard ${dashboard}, which has no nuxt.config file`);
  }
  return { id, packageDir, name, dir };
}

/** The layer a package ships, or undefined when it is not a plugin or declares no dashboard. */
export function pluginLayerOf(packageDir: string): PluginLayer | undefined {
  const plugin = readPluginPackage(packageDir);
  return plugin === undefined ? undefined : layerOf(plugin);
}

/**
 * Where a dependency of `rootDir` is installed, following Node's lookup: `node_modules/<name>` in
 * `rootDir`, then in each parent directory. This finds both an isolated install (linked in the
 * workspace's own node_modules) and a hoisted one (in the repository root's).
 */
function findInstalled(rootDir: string, dependency: string): string | undefined {
  for (let dir = rootDir; ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", dependency);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
    if (dirname(dir) === dir) return undefined;
  }
}

function installedPackageDirs(rootDir: string): string[] {
  const manifestPath = join(rootDir, "package.json");
  const json = readJson(manifestPath);
  const dependencies = isRecord(json) && isRecord(json.dependencies) ? Object.keys(json.dependencies) : [];
  return dependencies.map(dependency => {
    const dir = findInstalled(rootDir, dependency);
    if (dir === undefined) {
      throw new PluginLayerError(`${manifestPath} depends on ${dependency}, which is not installed`);
    }
    return dir;
  });
}

/** Whether `path` is a directory, following links; a broken link is reported. */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    throw new PluginLayerError(`${path} is a broken link or cannot be read`);
  }
}

function localPackageDirs(pluginsDir: string): string[] {
  if (!existsSync(pluginsDir) || !statSync(pluginsDir).isDirectory()) {
    throw new PluginLayerError(`The plugins directory ${pluginsDir} does not exist`);
  }
  // `statSync` follows links: a plugin linked into the directory counts like a copied one. Scoped
  // packages sit one level deeper, as in node_modules (`@scope/name`).
  const entries = readdirSync(pluginsDir).flatMap(entry => {
    const path = join(pluginsDir, entry);
    if (!entry.startsWith("@") || !isDirectory(path) || existsSync(join(path, "package.json"))) return [path];
    return readdirSync(path).map(name => join(path, name));
  });
  return entries.filter(dir => isDirectory(dir) && existsSync(join(dir, "package.json"))).map(dir => realpathSync(dir));
}

/** Code point order, the same on every machine (unlike `localeCompare`). */
export const byCodePoint = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

/** Every plugin dashboard layer the host can see, sorted by plugin id for a stable build. */
export function discoverPluginLayers({ rootDir, pluginsDir }: PluginLayerOptions): PluginLayer[] {
  const dirs = [
    ...installedPackageDirs(rootDir),
    ...(pluginsDir ? localPackageDirs(resolve(rootDir, pluginsDir)) : []),
  ];
  // Every plugin counts for duplicate ids, back-end-only ones included.
  const plugins = new Map<string, PluginPackage>();
  for (const dir of new Set(dirs)) {
    const plugin = readPluginPackage(dir);
    if (plugin === undefined) continue;
    const existing = plugins.get(plugin.id);
    if (existing !== undefined) {
      throw new PluginLayerError(
        `Two packages declare the plugin "${plugin.id}": ${existing.packageDir} and ${plugin.packageDir}`
      );
    }
    plugins.set(plugin.id, plugin);
  }
  return [...plugins.values()]
    .flatMap(plugin => layerOf(plugin) ?? [])
    .toSorted((left, right) => byCodePoint(left.id, right.id));
}

/** Layer directories for `extends`, after the dashboard layer so plugins cannot override it. */
export function pluginLayers(options: PluginLayerOptions): string[] {
  return discoverPluginLayers(options).map(layer => layer.dir);
}
