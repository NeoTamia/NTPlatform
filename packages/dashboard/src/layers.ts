// Build-time discovery of the dashboard layers that installed plugins ship. A host calls it from its
// nuxt.config.ts and passes the result to `extends`, so installing a plugin package (then rebuilding
// the dashboard) is enough to get its pages and navigation entry.
//
// A package ships a dashboard layer when its package.json has:
// - an `ntplatform` object: it is an NTPlatform plugin (the field is shared with the back-end
//   plugin loader);
// - an `exports["./dashboard"]` entry pointing at the layer's nuxt.config file.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export interface PluginLayerOptions {
  /** The host's directory: the `dependencies` of its package.json are the installed plugins. */
  readonly rootDir: string;
  /** Optional directory of plugin packages, one per subdirectory, outside the dependencies. */
  readonly pluginsDir?: string | undefined;
}

export interface PluginLayer {
  /** Package name. */
  readonly name: string;
  /** Layer directory, as Nuxt's `extends` expects it. */
  readonly dir: string;
}

export class PluginLayerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginLayerError";
  }
}

interface Manifest {
  readonly name: string;
  readonly ntplatform?: unknown;
  readonly exports?: unknown;
  readonly dependencies?: Readonly<Record<string, string>>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const isStringRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) && Object.values(value).every(entry => typeof entry === "string");

function readManifest(packageDir: string): Manifest {
  const path = join(packageDir, "package.json");
  if (!existsSync(path)) throw new PluginLayerError(`${packageDir} has no package.json. Run \`bun install\`?`);
  const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
  if (!isRecord(parsed) || typeof parsed.name !== "string") throw new PluginLayerError(`${path} has no name`);
  const { dependencies } = parsed;
  if (dependencies !== undefined && !isStringRecord(dependencies)) {
    throw new PluginLayerError(`${path} has invalid dependencies`);
  }
  return {
    name: parsed.name,
    ntplatform: parsed.ntplatform,
    exports: parsed.exports,
    ...(dependencies === undefined ? {} : { dependencies }),
  };
}

/** The file `exports["./dashboard"]` points at, for a plain path or an `import`/`default` condition. */
function dashboardExport(exports: unknown): string | undefined {
  if (!isRecord(exports)) return undefined;
  const target = exports["./dashboard"];
  if (typeof target === "string") return target;
  if (isRecord(target)) {
    const conditional = target.import ?? target.default;
    if (typeof conditional === "string") return conditional;
  }
  return undefined;
}

/** The layer a package ships, or undefined when it is not a plugin or has no dashboard. */
export function pluginLayerOf(packageDir: string): PluginLayer | undefined {
  const manifest = readManifest(packageDir);
  if (!isRecord(manifest.ntplatform)) return undefined;
  const target = dashboardExport(manifest.exports);
  if (target === undefined) return undefined;
  const config = resolve(packageDir, target);
  if (!existsSync(config)) {
    throw new PluginLayerError(`${manifest.name} exports "./dashboard" as ${target}, which does not exist`);
  }
  return { name: manifest.name, dir: dirname(config) };
}

function installedPackageDirs(rootDir: string): string[] {
  const { name, dependencies = {} } = readManifest(rootDir);
  return Object.keys(dependencies).map(dependency => {
    // Every package manager links a direct dependency at node_modules/<name>, the isolated
    // linker included; the real path keeps layer paths stable for Nuxt and Vite.
    const dir = join(rootDir, "node_modules", dependency);
    if (!existsSync(dir)) throw new PluginLayerError(`${name} depends on ${dependency}, which is not installed`);
    return realpathSync(dir);
  });
}

function localPackageDirs(pluginsDir: string): string[] {
  if (!existsSync(pluginsDir) || !statSync(pluginsDir).isDirectory()) {
    throw new PluginLayerError(`The plugins directory ${pluginsDir} does not exist`);
  }
  return readdirSync(pluginsDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(pluginsDir, entry.name, "package.json")))
    .map(entry => realpathSync(join(pluginsDir, entry.name)));
}

/** Every plugin dashboard layer the host can see, sorted by package name for a stable build. */
export function discoverPluginLayers({ rootDir, pluginsDir }: PluginLayerOptions): PluginLayer[] {
  const dirs = [
    ...installedPackageDirs(rootDir),
    ...(pluginsDir ? localPackageDirs(resolve(rootDir, pluginsDir)) : []),
  ];
  const layers = new Map<string, PluginLayer>();
  for (const dir of dirs) {
    const layer = pluginLayerOf(dir);
    if (layer === undefined) continue;
    const existing = layers.get(layer.name);
    if (existing !== undefined && existing.dir !== layer.dir) {
      throw new PluginLayerError(`${layer.name} is installed twice: ${existing.dir} and ${layer.dir}`);
    }
    layers.set(layer.name, layer);
  }
  return [...layers.values()].toSorted((left, right) => left.name.localeCompare(right.name));
}

/** Layer directories for `extends`, after the dashboard layer so plugins cannot override it. */
export function pluginLayers(options: PluginLayerOptions): string[] {
  return discoverPluginLayers(options).map(layer => layer.dir);
}
