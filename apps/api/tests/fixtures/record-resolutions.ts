/**
 * Preloaded (`bun --preload`) by the modularity test: writes every module specifier the process
 * resolved, one per line, to `RESOLUTIONS_OUT` when it exits.
 */
import { writeFileSync } from "node:fs";
import { plugin } from "bun";

const out = process.env.RESOLUTIONS_OUT;
if (!out) throw new Error("RESOLUTIONS_OUT is required");
const seen = new Set<string>();

plugin({
  name: "record-resolutions",
  setup(build) {
    build.onResolve({ filter: /.*/u }, args => {
      seen.add(args.path);
      // Resolved as usual: this plugin only watches.
      return undefined;
    });
  },
});

process.on("exit", () => writeFileSync(out, [...seen].join("\n")));
