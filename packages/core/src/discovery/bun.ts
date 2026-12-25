/**
 * Bun adapters of the plugin loader ports: `@neotamia/ntplatform-core/discovery/bun`.
 *
 * Loading code: each load imports the plugin module into a new `Bun.ModuleGraph`, which has its
 * own module registry. A new version therefore reads every file of the package from disk again,
 * even after a version that failed to load (Bun keeps a module whose linking or evaluation failed
 * in the registry that tried it, where deleting it from `require.cache` does not always drop it).
 * Path resolution is not redone: Bun caches it for the process, across graphs. An import that
 * resolved to `./greeting.ts` keeps looking for that file once it is renamed `greeting.js`, and a
 * symbolic link inside the package that points elsewhere keeps loading its old target, until the
 * host restarts. Such an import fails with `ImportFailed`, whose `missing` names the file.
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
import { existsSync, watch } from "node:fs";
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

/** Files below `directory`, skipping `node_modules` and hidden directories. */
async function walk(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const nested = await Promise.all(
    entries.map(async entry => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        return entry.name === "node_modules" || entry.name.startsWith(".") ? [] : walk(path);
      }
      // A symbolic link is listed by its target, which is what an import reads.
      const real = await realpath(path).catch(() => undefined);
      return real === undefined ? [] : [real];
    })
  );
  return nested.flat();
}

export const BunPluginFiles: Layer.Layer<PluginFiles> = Layer.succeed(PluginFiles, {
  realPath: path => Effect.promise(() => realpath(path).then(Option.some, () => Option.none<string>())),
  isFile: path =>
    Effect.promise(() =>
      stat(path).then(
        stats => stats.isFile(),
        () => false
      )
    ),
  isDirectory: path => Effect.promise(() => isDirectory(path)),
  identity: path =>
    Effect.promise(() =>
      stat(path).then(
        // The creation time tells apart a directory created again on a reused inode (ext4 does).
        stats => Option.some(`${stats.dev}:${stats.ino}:${stats.birthtimeMs}`),
        () => Option.none<string>()
      )
    ),
  fingerprint: path =>
    Effect.promise(async () => {
      try {
        // The time first: a write that lands between the two reads then looks newer, not older.
        const { mtimeMs, ctimeMs } = await stat(path);
        const contents = await readFile(path);
        return Option.some({ digest: Bun.hash(contents).toString(36), modifiedAt: mtimeMs, changedAt: ctimeMs });
      } catch {
        return Option.none();
      }
    }),
  listFiles: directory => Effect.promise(() => realpath(directory).then(walk, () => [])),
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
      // Imported first, the helper is the graph's main module: `import.meta.main` stays false in
      // the plugin's modules, as it is for any module a host imports.
      const helper = yield* Effect.promise(
        // The helper's namespace is typed by what it exports above.
        (): Promise<{ readonly loadedFiles: () => string[] }> => graph.import(LOADED_FILES)
      );
      const loaded = (): string[] => helper.loadedFiles().filter(file => !file.startsWith("data:"));
      const namespace = yield* Effect.tryPromise({
        try: (): Promise<unknown> => graph.import(path),
        catch: cause => {
          const missing = missingFile(cause);
          return new ImportFailed({ path, cause, files: loaded(), ...(missing === undefined ? {} : { missing }) });
        },
      }).pipe(
        Effect.tapError(() => release),
        // A pending import stays pending once its graph is disposed; the caller moves on.
        Effect.onInterrupt(() => release)
      );
      return { namespace, files: Effect.sync(loaded), release };
    }),
});

/**
 * The file an import failed to read because it no longer exists. Bun reports it only in the
 * message (`Could not read "<path>": No such file or directory (ENOENT)`), with no code.
 */
function missingFile(cause: unknown): string | undefined {
  if (!(cause instanceof Error)) return undefined;
  const found = /^Could not read "(?<file>.+)": No such file or directory \(ENOENT\)/u.exec(cause.message);
  const file = found?.groups?.["file"];
  return file !== undefined && !existsSync(file) ? file : undefined;
}

/** Both Bun adapters. */
export const BunPluginLoaderPorts: Layer.Layer<PluginFiles | ModuleImporter> = Layer.mergeAll(
  BunPluginFiles,
  BunModuleImporter
);

/** The plugin loader on Bun's filesystem and module system. */
export const bunPluginLoader = (options: PluginLoaderOptions): Layer.Layer<PluginLoader, never, PluginManager> =>
  PluginLoader.layer(options).pipe(Layer.provide(BunPluginLoaderPorts));
