// Starts each scenario's host with `record.ts` preloaded and checks which packages it resolved,
// loaded and installed. See `scenarios.ts`. Packed scenarios need `bun run pack:npm` first, and
// the API scenarios a test database (TEST_DATABASE_URL): `bun run test:modularity` packs, then
// runs this file.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { scenarios, type Scenario } from "./scenarios";

const root = resolve(import.meta.dir, "..", "..");
const archives = join(root, "dist", "npm");
const manifest = (await Bun.file(join(root, "package.json")).json()) as {
  workspaces: { packages: string[]; catalog: Record<string, string> };
};
const temporary: string[] = [];

afterAll(async () => {
  await Promise.all(temporary.map(path => rm(path, { recursive: true, force: true })));
});

/** The package a bare specifier names, or `undefined` for a relative, absolute or built-in one. */
function packageOfSpecifier(specifier: string): string | undefined {
  if (/^(\.|\/|node:|bun:|bun$)/u.test(specifier)) return undefined;
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** Directories of the repository's workspaces, by package name: their files are not in node_modules. */
async function workspaceDirectories(): Promise<Map<string, string>> {
  const paths = manifest.workspaces.packages.flatMap(pattern => [
    ...new Bun.Glob(`${pattern}/package.json`).scanSync({ cwd: root }),
  ]);
  const entries = await Promise.all(
    paths.map(async path => {
      const { name } = (await Bun.file(join(root, path)).json()) as { name: string };
      return [join(root, dirname(path)) + sep, name] as const;
    })
  );
  return new Map(entries);
}

/** The package a loaded file belongs to. */
function packageOfFile(file: string, workspaces: Map<string, string>): string | undefined {
  const marker = `${sep}node_modules${sep}`;
  const index = file.lastIndexOf(marker);
  if (index >= 0) return packageOfSpecifier(file.slice(index + marker.length).replaceAll(sep, "/"));
  for (const [directory, name] of workspaces) if (file.startsWith(directory)) return name;
  return undefined;
}

/** Names of every package installed under `directory`'s node_modules, at any depth. */
async function installedPackages(directory: string): Promise<Set<string>> {
  const names = new Set<string>();
  const modules = join(directory, "node_modules");
  const glob = new Bun.Glob("**/package.json");
  for await (const path of glob.scan({ cwd: modules, dot: true, followSymlinks: false })) {
    const name = packageOfFile(join(modules, path), new Map());
    if (name) names.add(name);
  }
  return names;
}

const packageName = (component: string) => `@neotamia/ntplatform-${component}`;

const version = (spec: string, name: string) => (spec === "catalog:" ? manifest.workspaces.catalog[name]! : spec);

/** A temporary project that depends on the scenario's archives, every archive overriding its name. */
async function packedProject(project: Extract<Scenario["project"], { kind: "packed" }>): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "ntplatform-modularity-"));
  temporary.push(directory);
  const all = [...new Bun.Glob("*.tgz").scanSync({ cwd: archives })].map(file => file.replace(/\.tgz$/u, ""));
  if (all.length === 0) throw new Error("dist/npm holds no archive: run bun run pack:npm");
  const archive = (component: string) => `file:${join(archives, `${component}.tgz`)}`;
  const chosen = all.filter(component => !project.except.some(pattern => pattern.test(packageName(component))));
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      name: "ntplatform-modularity-consumer",
      private: true,
      type: "module",
      dependencies: {
        ...Object.fromEntries(chosen.map(component => [packageName(component), archive(component)])),
        ...Object.fromEntries(Object.entries(project.dependencies).map(([dep, spec]) => [dep, version(spec, dep)])),
      },
      // A package that depends on another one of the release gets the archive, never the registry.
      overrides: Object.fromEntries(all.map(component => [packageName(component), archive(component)])),
    })
  );
  await cp(join(import.meta.dir, "consumer"), directory, { recursive: true });
  const install = Bun.spawnSync(["bun", "install", "--ignore-scripts", "--no-summary"], {
    cwd: directory,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (install.exitCode !== 0) throw new Error(`bun install failed:\n${install.stderr.toString()}`);
  return directory;
}

interface Report {
  readonly exitCode: number;
  readonly output: string;
  /** Packages the process resolved by name or loaded files of. */
  readonly loaded: Set<string>;
  /** Packages installed in the project: only for a packed project. */
  readonly installed: Set<string>;
}

/** `TEST_DATABASE_URL`, refusing one whose database name does not contain `test`. */
function testDatabaseUrl(): string {
  const value = process.env.TEST_DATABASE_URL;
  if (!value) throw new Error("TEST_DATABASE_URL is required: the API scenarios run its migrations");
  if (!new URL(value).pathname.toLowerCase().includes("test")) {
    throw new Error("TEST_DATABASE_URL must target a database whose name contains 'test'");
  }
  return value;
}

/** A TCP port nothing listens on right now. */
function freePort(): number {
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } });
  const { port } = server;
  server.stop(true);
  return port;
}

/** Runs the process until it exits, or until it prints `readyWhen` and stops on SIGTERM. */
async function spawn(
  command: string[],
  options: { cwd: string; env: Record<string, string>; readyWhen: string | undefined }
): Promise<{ exitCode: number; output: string; ready: boolean }> {
  const child = Bun.spawn(command, { cwd: options.cwd, env: options.env, stdout: "pipe", stderr: "pipe" });
  let output = "";
  let ready = false;
  const deadline = setTimeout(() => child.kill("SIGKILL"), 60_000);
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      output += decoder.decode(chunk, { stream: true });
      if (!ready && options.readyWhen !== undefined && output.includes(options.readyWhen)) {
        ready = true;
        child.kill("SIGTERM");
      }
    }
  };
  await Promise.all([read(child.stdout), read(child.stderr), child.exited]);
  clearTimeout(deadline);
  return { exitCode: child.exitCode ?? -1, output, ready };
}

async function run(scenario: Scenario): Promise<Report> {
  const packed = scenario.project.kind === "packed";
  const cwd = packed ? await packedProject(scenario.project as never) : join(root, scenario.project.cwd);
  const reportDirectory = await mkdtemp(join(tmpdir(), "ntplatform-modularity-report-"));
  temporary.push(reportDirectory);
  const reportFile = join(reportDirectory, "report.json");
  const child = await spawn(["bun", "--no-env-file", "--preload", join(import.meta.dir, "record.ts"), scenario.entry], {
    cwd,
    // Only what the scenario sets: nothing from the caller's environment chooses a backend.
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      NODE_ENV: "test",
      MODULARITY_REPORT: reportFile,
      ...scenario.env?.({ testDatabaseUrl, port: freePort() }),
    },
    readyWhen: scenario.readyWhen,
  });
  if (scenario.readyWhen !== undefined && !child.ready) {
    throw new Error(`${scenario.entry} never printed ${scenario.readyWhen}:\n${child.output}`);
  }
  if (!existsSync(reportFile)) throw new Error(`${scenario.entry} wrote no report:\n${child.output}`);
  const { specifiers, files } = JSON.parse(await readFile(reportFile, "utf8")) as {
    specifiers: string[];
    files: string[];
  };
  const workspaces = await workspaceDirectories();
  const loaded = new Set(
    [
      // An absolute specifier is a file: the loader imports plugins by path, and releases them
      // from the module registry when it stops.
      ...specifiers.map(specifier =>
        isAbsolute(specifier) ? packageOfFile(specifier, workspaces) : packageOfSpecifier(specifier)
      ),
      ...files.map(file => packageOfFile(file, workspaces)),
    ].filter((name): name is string => name !== undefined)
  );
  return {
    exitCode: child.exitCode,
    output: child.output,
    loaded,
    installed: packed ? await installedPackages(cwd) : new Set(),
  };
}

const matching = (names: Set<string>, patterns: readonly RegExp[]) =>
  [...names].filter(name => patterns.some(pattern => pattern.test(name))).toSorted();

describe("modularity", () => {
  for (const scenario of scenarios) {
    test(
      scenario.name,
      async () => {
        const report = await run(scenario);
        if (scenario.mustSucceed && report.exitCode !== 0) {
          throw new Error(`${relative(root, scenario.entry)} exited with ${report.exitCode}:\n${report.output}`);
        }
        expect({ loaded: matching(report.loaded, scenario.forbidden) }).toEqual({ loaded: [] });
        expect({ installed: matching(report.installed, scenario.forbidden) }).toEqual({ installed: [] });
        expect(scenario.required.filter(name => !report.loaded.has(name))).toEqual([]);
      },
      120_000
    );
  }
});
