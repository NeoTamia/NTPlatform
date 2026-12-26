// Which package a specifier or a file belongs to, shared by the modularity checks.
import { dirname, join, resolve, sep } from "node:path";

export const root = resolve(import.meta.dir, "..", "..");
export const manifest = (await Bun.file(join(root, "package.json")).json()) as {
  workspaces: { packages: string[]; catalog: Record<string, string> };
};

/** The package a bare specifier names, or `undefined` for a relative, absolute or built-in one. */
export function packageOfSpecifier(specifier: string): string | undefined {
  if (/^(\.|\/|node:|bun:|bun$)/u.test(specifier)) return undefined;
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** Directories of the repository's workspaces, by package name: their files are not in node_modules. */
export async function workspaceDirectories(): Promise<Map<string, string>> {
  const paths = manifest.workspaces.packages.flatMap(pattern =>
    Array.from(new Bun.Glob(`${pattern}/package.json`).scanSync({ cwd: root }))
  );
  const entries = await Promise.all(
    paths.map(async path => {
      const { name } = (await Bun.file(join(root, path)).json()) as { name: string };
      return [join(root, dirname(path)) + sep, name] as const;
    })
  );
  return new Map(entries);
}

/** The package a loaded file belongs to. */
export function packageOfFile(file: string, workspaces: Map<string, string>): string | undefined {
  const marker = `${sep}node_modules${sep}`;
  const index = file.lastIndexOf(marker);
  if (index >= 0) return packageOfSpecifier(file.slice(index + marker.length).replaceAll(sep, "/"));
  for (const [directory, name] of workspaces) if (file.startsWith(directory)) return name;
  return undefined;
}
