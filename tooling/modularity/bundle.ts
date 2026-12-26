/**
 * What `bun build` inlines in a bundle, module by module. Bun marks each inlined module with a
 * `// <path>` comment. A module that is only imported dynamically (and the modules only it
 * imports) is wrapped in `var init_x = __esm(() => { ... })`: its initializers run when the
 * `import()` does. Before that, only what JavaScript hoists runs: function declarations, and
 * `var` declarations whose initializers Bun leaves outside the wrapper because they are constants
 * (string literals, `var { RedisClient } = globalThis.Bun`). No connection, no computation.
 *
 * Run `bun tooling/modularity/bundle.ts apps/api/src/index.ts` to list the packages a bundle of
 * that entry point inlines, and which of their modules are lazy.
 *
 * @module
 */
import { resolve } from "node:path";
import { packageOfFile, workspaceDirectories } from "./packages";

export interface InlinedModule {
  /** Absolute path of the module's source. */
  readonly path: string;
  readonly packageName: string | undefined;
  /** Whether its initializers wait for an `init_*()` call, that is for an `import()`. */
  readonly lazy: boolean;
}

/** Bundles `entry` as the API's build does (`bun build --target bun`) and lists what it inlined. */
export async function inlinedModules(entry: string): Promise<InlinedModule[]> {
  const build = await Bun.build({ entrypoints: [entry], target: "bun" });
  if (!build.success) throw new AggregateError(build.logs, `bun build ${entry} failed`);
  const output = build.outputs[0];
  if (!output) throw new Error(`bun build ${entry} produced nothing`);
  const text = await output.text();
  const workspaces = await workspaceDirectories();
  const markers = [...text.matchAll(/^\/\/ (\S+\.(?:[cm]?[jt]sx?|json))$/gmu)];
  return markers.map((marker, index) => {
    const section = text.slice(marker.index, markers[index + 1]?.index ?? text.length);
    // Bun writes marker paths relative to the working directory.
    const path = resolve(process.cwd(), marker[1]!);
    return { path, packageName: packageOfFile(path, workspaces), lazy: section.includes("= __esm(") };
  });
}

if (import.meta.main) {
  const entry = process.argv[2];
  if (!entry) throw new Error("usage: bun tooling/modularity/bundle.ts <entry point>");
  const modules = await inlinedModules(resolve(entry));
  const byPackage = Map.groupBy(modules, module => module.packageName ?? "(entry)");
  for (const [name, list] of [...byPackage].toSorted(([a], [b]) => a.localeCompare(b))) {
    const lazy = list.filter(module => module.lazy).length;
    console.info(`${name}: ${list.length} modules, ${lazy} lazy`);
  }
}
