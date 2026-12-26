/**
 * What the API's bundle inlines, module by module. `bun build` marks each inlined module with a
 * `// <path>` comment, relative to the directory it ran in. The optional backends must not be
 * among them: the API's build leaves them `--external`, and the image installs only the chosen
 * ones (`CACHE_BACKENDS`, `AUTH_BACKENDS`). The build splits the bundle (`--splitting`, so that a
 * backend's glue loads only with it): every file of `dist/` counts.
 *
 * `bun tooling/modularity/bundle.ts` builds the API as `bun run build` does and lists what its
 * bundle inlines, by package: what to weigh before inlining a package or leaving it external.
 *
 * @module
 */
import { join, resolve } from "node:path";
import { packageOfFile, root, workspaceDirectories } from "./packages";

/** Where the API is built, and its bundle. */
export const api = join(root, "apps", "api");
export const apiBundle = join(api, "dist");

/** Builds the API with its own `build` script, flags included. */
export function buildApi(): void {
  const build = Bun.spawnSync(["bun", "run", "build"], { cwd: api, stdout: "pipe", stderr: "pipe" });
  if (build.exitCode !== 0) throw new Error(`the API's build failed:\n${build.stderr.toString()}`);
}

export interface InlinedModule {
  /** Absolute path of the module's source. */
  readonly path: string;
  readonly packageName: string | undefined;
}

/** The modules a bundle built in `directory` inlined, in every file of `bundle` (its entry points and chunks). */
export async function inlinedModules(bundle: string, directory: string): Promise<InlinedModule[]> {
  const files = Array.from(new Bun.Glob("*.js").scanSync({ cwd: bundle }));
  const texts = await Promise.all(files.map(file => Bun.file(join(bundle, file)).text()));
  const workspaces = await workspaceDirectories();
  return texts.flatMap(text =>
    [...text.matchAll(/^\/\/ (\S+\.(?:[cm]?[jt]sx?|json))$/gmu)].map(([, relative]) => {
      const path = resolve(directory, relative!);
      return { path, packageName: packageOfFile(path, workspaces) };
    })
  );
}

if (import.meta.main) {
  buildApi();
  const modules = await inlinedModules(apiBundle, api);
  const byPackage = Map.groupBy(modules, module => module.packageName ?? "(unknown)");
  for (const [name, list] of [...byPackage].toSorted(([a], [b]) => a.localeCompare(b))) {
    console.info(`${name}: ${list.length} modules`);
  }
}
