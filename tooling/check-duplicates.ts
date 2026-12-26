// Fails when a catalog package is installed more than once. With the isolated linker, two copies of
// the same package (for example Elysia or Drizzle resolved against different peers) make their types
// incompatible and surface as unreadable type errors far from the cause.
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";

interface Workspaces {
  catalog?: Record<string, string>;
  catalogs?: Record<string, Record<string, string>>;
}

const { workspaces } = (await Bun.file("package.json").json()) as { workspaces: Workspaces };

// An npm alias ("@typescript/native": "npm:typescript@7.1.2") is installed under the aliased package.
const resolve = (name: string, spec: string) =>
  spec.startsWith("npm:")
    ? { name: spec.slice(4, spec.lastIndexOf("@")), version: spec.slice(spec.lastIndexOf("@") + 1) }
    : { name, version: spec };

// Each distinct version declared across the catalogs may be installed once. A package pinned on
// purpose in a named catalog (such as TypeScript 6 for the Vue compiler, whose wrapper package pulls
// in typescript@6) is allowed one copy more under its own name as well.
const versions = new Map<string, Set<string>>();
const allow = (name: string, version: string) => versions.set(name, (versions.get(name) ?? new Set()).add(version));
for (const [alias, spec] of Object.entries(workspaces.catalog ?? {})) {
  const { name, version } = resolve(alias, spec);
  allow(name, version);
}
for (const [catalogName, catalog] of Object.entries(workspaces.catalogs ?? {})) {
  for (const [alias, spec] of Object.entries(catalog)) {
    const { name, version } = resolve(alias, spec);
    allow(name, version);
    if (name !== alias) allow(alias, `catalog:${catalogName}`);
  }
}
const store = "node_modules/.bun";
const installed = readdirSync(store);

/**
 * Copies that only these packages link, as an optional peer they never load at runtime: such a
 * copy never meets the workspace's own in a type check. Bun resolves an optional peer whenever the
 * install has the package, against the TypeScript of the workspace that pulls the dependency in.
 */
const optionalPeerCopies: Readonly<Record<string, readonly string[]>> = {
  // better-auth declares Vue for its Vue client, which `packages/auth-better-auth` never imports:
  // in that server package, Vue resolves against TypeScript 7, not the Vue compiler's TypeScript 6.
  vue: ["better-auth"],
};

/** Package name of a store entry: `@scope+name@1.0.0+hash` is `@scope/name`. */
const packageOf = (entry: string) => entry.slice(0, entry.indexOf("@", 1)).replace("+", "/");

/** The packages, workspaces included, whose `node_modules/<name>` is this store entry. */
function dependentsOf(name: string, copy: string): string[] {
  const target = realpathSync(join(store, copy, "node_modules", name));
  const linked = (dir: string) => {
    const path = join(dir, "node_modules", name);
    return existsSync(path) && realpathSync(path) === target;
  };
  const workspaceDirs = ["apps", "packages", "plugins"].flatMap(root =>
    existsSync(root) ? readdirSync(root).map(dir => join(root, dir)) : []
  );
  return [
    ...installed.filter(entry => entry !== copy && linked(join(store, entry))).map(packageOf),
    ...workspaceDirs.filter(linked),
  ];
}

const duplicates = [...versions]
  .map(([name, declared]) => {
    const prefix = `${name.replace("/", "+")}@`;
    const copies = installed.filter(entry => entry.startsWith(prefix));
    const tolerated = optionalPeerCopies[name] ?? [];
    const peerOnly = copies.filter(copy => {
      const dependents = dependentsOf(name, copy);
      return dependents.length > 0 && dependents.every(dependent => tolerated.includes(dependent));
    });
    return { name, allowed: declared.size + peerOnly.length, copies };
  })
  .filter(({ allowed, copies }) => copies.length > allowed);

for (const { name, allowed, copies } of duplicates) {
  console.error(`${name} is installed ${copies.length} times (expected ${allowed}): ${copies.join(", ")}`);
}
if (duplicates.length > 0) {
  console.error("Stale copies after a version change? Reinstall with: rm -rf node_modules && bun install");
  process.exit(1);
}
console.info(`${versions.size} catalog packages, one copy per declared version`);
