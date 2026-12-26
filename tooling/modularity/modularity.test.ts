// Starts each scenario's host with `record.ts` preloaded and checks which packages it resolved,
// loaded and installed. See `scenarios.ts`. Packed scenarios need `bun run pack:npm` first:
// `bun run test:modularity` packs, then runs this file.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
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
  const archive = (component: string) => `file:${join(archives, `${component}.tgz`)}`;
  for (const component of project.packages) {
    if (!all.includes(component)) throw new Error(`dist/npm/${component}.tgz is missing: run bun run pack:npm`);
  }
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      name: "ntplatform-modularity-consumer",
      private: true,
      type: "module",
      dependencies: {
        ...Object.fromEntries(project.packages.map(component => [packageName(component), archive(component)])),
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

async function run(scenario: Scenario): Promise<Report> {
  const packed = scenario.project.kind === "packed";
  const cwd = packed ? await packedProject(scenario.project as never) : join(root, scenario.project.cwd);
  const reportDirectory = await mkdtemp(join(tmpdir(), "ntplatform-modularity-report-"));
  temporary.push(reportDirectory);
  const reportFile = join(reportDirectory, "report.json");
  const child = Bun.spawnSync(
    ["bun", "--no-env-file", "--preload", join(import.meta.dir, "record.ts"), scenario.entry],
    {
      cwd,
      // Only what the scenario sets: nothing from the caller's environment chooses a backend.
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        NODE_ENV: "test",
        MODULARITY_REPORT: reportFile,
        ...scenario.env,
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 60_000,
    }
  );
  const output = `${child.stdout.toString()}${child.stderr.toString()}`;
  if (!existsSync(reportFile)) throw new Error(`${scenario.entry} wrote no report:\n${output}`);
  const { specifiers, files } = JSON.parse(await readFile(reportFile, "utf8")) as {
    specifiers: string[];
    files: string[];
  };
  const workspaces = await workspaceDirectories();
  const loaded = new Set(
    [...specifiers.map(packageOfSpecifier), ...files.map(file => packageOfFile(file, workspaces))].filter(
      (name): name is string => name !== undefined
    )
  );
  return {
    exitCode: child.exitCode ?? -1,
    output,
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
