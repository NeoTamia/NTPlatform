/**
 * Bun adapters of the plugin loader ports: `@neotamia/ntplatform-core/discovery/bun`.
 *
 * Loading code: each load imports the plugin module into a new `Bun.ModuleGraph`, which has its
 * own module registry. A new version therefore always reads every file of the package from disk,
 * even after a version that failed to load (Bun keeps a module whose linking or evaluation failed
 * in the registry that tried it, where deleting it from `require.cache` does not always drop it).
 * Releasing a load disposes its graph: its modules go, and so do the timers, servers and sockets
 * their code opened. A cache-busting query (`import("./plugin.ts?v=2")`) would not do: it only
 * reloads the entry file, keeps its relative imports, and keeps every version in the registry.
 *
 * Limits: `Bun.ModuleGraph` is experimental. It is not a sandbox: `globalThis`, `process` and
 * builtin modules are shared. Each graph has its own copies of the packages it imports (`effect`,
 * the SDK...), sharing their compiled code: Effect values and services cross graphs, `instanceof`
 * on a class of another graph does not. What the host runs on a plugin's behalf (its `enable`, its
 * finalizers) runs in the host's context, so `dispose` does not close what that code opens: the
 * plugin's `Scope` does.
 *
 * @module
 */
import { watch } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect, Layer, Option } from "effect";
import type { PluginManager } from "../manager";
import { FileSystemError, ImportFailed } from "./errors";
import { PluginLoader, type PluginLoaderOptions } from "./loader";
import { ModuleImporter, PluginFiles } from "./ports";

const isDirectory = (path: string): Promise<boolean> =>
  stat(path).then(
    stats => stats.isDirectory(),
    () => false
  );

export const BunPluginFiles: Layer.Layer<PluginFiles> = Layer.succeed(PluginFiles, {
  realPath: path => Effect.promise(() => realpath(path).then(Option.some, () => Option.none<string>())),
  isFile: path =>
    Effect.promise(() =>
      stat(path).then(
        stats => stats.isFile(),
        () => false
      )
    ),
  fingerprint: path =>
    Effect.promise(() =>
      readFile(path).then(
        contents => Option.some(Bun.hash(contents).toString(36)),
        () => Option.none<string>()
      )
    ),
  readDirectory: path =>
    Effect.tryPromise({ try: () => readdir(path), catch: cause => new FileSystemError({ path, cause }) }),
  readJson: path =>
    Effect.tryPromise({
      try: async (): Promise<unknown> => JSON.parse(await readFile(path, "utf8")),
      catch: cause => new FileSystemError({ path, cause }),
    }),
  resolvePackage: (name, directory) =>
    Effect.promise(async () => {
      for (let current = directory; ; current = dirname(current)) {
        const candidate = join(current, "node_modules", name);
        // oxlint-disable-next-line no-await-in-loop -- the lookup stops at the nearest match.
        if (await isDirectory(candidate)) return Option.some(candidate);
        if (dirname(current) === current) return Option.none<string>();
      }
    }),
  watch: (directory, listener) =>
    Effect.asVoid(
      Effect.acquireRelease(
        Effect.try({
          try: () => {
            let released = false;
            const watcher = watch(directory, { recursive: true }, (_event, filename) =>
              // Bun gives no file name when the change is about the directory itself.
              listener.onChange(typeof filename === "string" ? filename : "")
            );
            watcher.on("error", cause => {
              if (!released) listener.onClose(new FileSystemError({ path: directory, cause }));
            });
            watcher.on("close", () => {
              if (!released) listener.onClose();
            });
            return {
              close: () => {
                released = true;
                watcher.close();
              },
            };
          },
          catch: cause => new FileSystemError({ path: directory, cause }),
        }),
        watcher => Effect.sync(watcher.close)
      )
    ),
});

/** Evaluated in a graph, `require.cache` is the graph's: the files its modules came from. */
const LOADED_FILES = "data:text/javascript,export const loadedFiles = () => Object.keys(require.cache);";

export const BunModuleImporter: Layer.Layer<ModuleImporter> = Layer.succeed(ModuleImporter, {
  load: (path, onUncaught) =>
    Effect.gen(function* () {
      const graph = new Bun.ModuleGraph({ onError: onUncaught });
      const release = Effect.sync(() => graph.dispose());
      const namespace = yield* Effect.tryPromise({
        try: (): Promise<unknown> => graph.import(path),
        catch: cause => new ImportFailed({ path, cause }),
      }).pipe(Effect.tapError(() => release));
      const files = yield* Effect.promise(async () => {
        // The helper's own namespace is typed by what it exports above.
        const helper: { readonly loadedFiles: () => string[] } = await graph.import(LOADED_FILES);
        return helper.loadedFiles().filter(file => !file.startsWith("data:"));
      });
      return { namespace, files, release };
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
