// Build-time discovery of the dashboard layers that installed plugins ship. A host calls it from its
// nuxt.config.ts and passes the result to `extends`, so installing a plugin package (then rebuilding
// the dashboard) is enough to get its pages and navigation entry.
//
// A package ships a dashboard layer when its package.json declares the shared plugin manifest
// (`@neotamia/ntplatform-sdk/manifest`) with a `dashboard` entry: the directory of a Nuxt layer,
// relative to the package and inside it.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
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

/** The layer a package ships, or undefined when it does not declare a dashboard. */
export function pluginLayerOf(packageDir: string): PluginLayer | undefined {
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
  if (dashboard === undefined) return undefined;

  const name = manifest.name ?? root;
  const target = resolve(root, dashboard);
  if (!existsSync(target) || !statSync(target).isDirectory()) {
    throw new PluginLayerError(`${name} declares the dashboard ${dashboard}, which is not a directory`);
  }
  // Resolve links before the check, so a link cannot point the layer outside the package.
  const dir = realpathSync(target);
  if (!isInside(root, dir)) {
    throw new PluginLayerError(`${name} declares the dashboard ${dashboard}, which is outside the package`);
  }
  if (!NUXT_CONFIGS.some(config => existsSync(join(dir, config)))) {
    throw new PluginLayerError(`${name} declares the dashboard ${dashboard}, which has no nuxt.config file`);
  }
  return { id, packageDir: root, name, dir };
}

function installedPackageDirs(rootDir: string): string[] {
  const manifestPath = join(rootDir, "package.json");
  const json = readJson(manifestPath);
  const dependencies = isRecord(json) && isRecord(json.dependencies) ? Object.keys(json.dependencies) : [];
  return dependencies.map(dependency => {
    // Every package manager links a direct dependency at node_modules/<name>, the isolated
    // linker included.
    const dir = join(rootDir, "node_modules", dependency);
    if (!existsSync(dir))
      throw new PluginLayerError(`${manifestPath} depends on ${dependency}, which is not installed`);
    return realpathSync(dir);
  });
}

function localPackageDirs(pluginsDir: string): string[] {
  if (!existsSync(pluginsDir) || !statSync(pluginsDir).isDirectory()) {
    throw new PluginLayerError(`The plugins directory ${pluginsDir} does not exist`);
  }
  return (
    readdirSync(pluginsDir)
      .map(entry => join(pluginsDir, entry))
      // `statSync` follows links: a plugin linked into the directory counts like a copied one.
      .filter(dir => statSync(dir).isDirectory() && existsSync(join(dir, "package.json")))
      .map(dir => realpathSync(dir))
  );
}

/** Code point order, the same on every machine (unlike `localeCompare`). */
export const byCodePoint = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

/** Every plugin dashboard layer the host can see, sorted by plugin id for a stable build. */
export function discoverPluginLayers({ rootDir, pluginsDir }: PluginLayerOptions): PluginLayer[] {
  const dirs = [
    ...installedPackageDirs(rootDir),
    ...(pluginsDir ? localPackageDirs(resolve(rootDir, pluginsDir)) : []),
  ];
  const layers = new Map<string, PluginLayer>();
  for (const dir of new Set(dirs)) {
    const layer = pluginLayerOf(dir);
    if (layer === undefined) continue;
    const existing = layers.get(layer.id);
    if (existing !== undefined) {
      throw new PluginLayerError(
        `Two packages declare the plugin "${layer.id}": ${existing.packageDir} and ${layer.packageDir}`
      );
    }
    layers.set(layer.id, layer);
  }
  return [...layers.values()].toSorted((left, right) => byCodePoint(left.id, right.id));
}

/** Layer directories for `extends`, after the dashboard layer so plugins cannot override it. */
export function pluginLayers(options: PluginLayerOptions): string[] {
  return discoverPluginLayers(options).map(layer => layer.dir);
}
