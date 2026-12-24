/**
 * Bun adapters of the plugin loader ports.
 *
 * Reloading code: Bun keeps ES modules and CommonJS modules in one registry, `require.cache`,
 * keyed by real path. Deleting the entries of a package makes the next `import()` read and evaluate
 * every file of that package again. A cache-busting query (`import("./plugin.ts?v=2")`) is not
 * enough: it only reloads the entry file, its relative imports stay cached, and every version stays
 * in the registry for the life of the process.
 *
 * @module
 */
import { watch } from "node:fs";
import { readdir, readFile, realpath } from "node:fs/promises";
import { sep } from "node:path";
import { Effect, Layer, Option } from "effect";
import { FileSystemError, ImportFailed } from "./errors";
import type { PluginManager } from "../manager";
import { PluginLoader, type PluginLoaderOptions } from "./loader";
import { ModuleImporter, PluginFiles } from "./ports";

export const BunPluginFiles: Layer.Layer<PluginFiles> = Layer.succeed(PluginFiles, {
  realPath: path => Effect.promise(() => realpath(path).then(Option.some, () => Option.none<string>())),
  readDirectory: path =>
    Effect.tryPromise({ try: () => readdir(path), catch: cause => new FileSystemError({ path, cause }) }),
  readJson: path =>
    Effect.tryPromise({
      try: async (): Promise<unknown> => JSON.parse(await readFile(path, "utf8")),
      catch: cause => new FileSystemError({ path, cause }),
    }),
  watch: (directory, onChange) =>
    Effect.asVoid(
      Effect.acquireRelease(
        Effect.try({
          try: () =>
            watch(directory, { recursive: true }, (_event, filename) => {
              if (filename !== null) onChange(filename);
            }),
          catch: cause => new FileSystemError({ path: directory, cause }),
        }),
        watcher => Effect.sync(() => watcher.close())
      )
    ),
});

export const BunModuleImporter: Layer.Layer<ModuleImporter> = Layer.succeed(ModuleImporter, {
  load: path =>
    Effect.tryPromise({
      try: async (): Promise<unknown> => import(path),
      catch: cause => new ImportFailed({ path, cause }),
    }),
  evict: root =>
    Effect.sync(() => {
      const prefix = root.endsWith(sep) ? root : root + sep;
      let evicted = 0;
      for (const key of Object.keys(require.cache)) {
        if (!key.startsWith(prefix)) continue;
        delete require.cache[key];
        evicted++;
      }
      return evicted;
    }),
});

/** Both Bun adapters. */
export const BunPluginLoaderPorts: Layer.Layer<PluginFiles | ModuleImporter> = Layer.mergeAll(
  BunPluginFiles,
  BunModuleImporter
);

/** The plugin loader on Bun's filesystem and module system. */
export const bunPluginLoader = (options: PluginLoaderOptions): Layer.Layer<PluginLoader, never, PluginManager> =>
  PluginLoader.layer(options).pipe(Layer.provide(BunPluginLoaderPorts));
