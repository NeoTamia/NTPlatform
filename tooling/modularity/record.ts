// Preloaded with `bun --preload`: records the specifier of every module the process resolves and
// the path of every module it loaded, and writes both as JSON to MODULARITY_REPORT on exit.
import { writeFileSync } from "node:fs";

const report = process.env.MODULARITY_REPORT;
if (!report) throw new Error("MODULARITY_REPORT is required");

const specifiers = new Set<string>();
Bun.plugin({
  name: "modularity-recorder",
  setup(build) {
    build.onResolve({ filter: /.*/u }, ({ path }) => {
      specifiers.add(path);
      // Nothing returned: Bun resolves the module as it would without the plugin.
      return undefined;
    });
  },
});

process.on("exit", () => {
  // Bun lists ES modules in `require.cache` too, by absolute path.
  writeFileSync(report, JSON.stringify({ specifiers: [...specifiers], files: Object.keys(require.cache) }));
});
