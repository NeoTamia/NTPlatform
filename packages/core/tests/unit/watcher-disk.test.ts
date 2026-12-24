/**
 * What the watcher does when the watched directory itself changes, on a real filesystem: a tmpfs
 * does not reuse inodes the way ext4 does.
 */
import { describe, expect, test } from "bun:test";
import { mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { WatchListener } from "@neotamia/ntplatform-core/discovery";
import { Effect } from "effect";
import {
  eventually,
  greeterSource,
  manifest,
  paths,
  pluginPackage,
  setup,
  useTemporaryDirectory,
  writeGreeter,
  writePackage,
} from "./support/plugins";

useTemporaryDirectory({ onDisk: true });

describe("watched directory, on disk", () => {
  test("a directory swapped in with a package of the same name loads that package's code", async () => {
    await writeGreeter("old");
    const { events, run, watch } = await setup();
    await run(loader => loader.discover);
    await run((_, manager) => manager.enableAll);
    await watch();

    // The next release of the whole directory, with a `greeter` of the same name.
    const next = join(paths.tmp, "plugins.next");
    await writePackage(join(next, "greeter"), {
      "package.json": manifest("greeter"),
      "src/greeting.ts": `export const greeting = "new";`,
      "src/plugin.ts": greeterSource(),
    });
    await rename(paths.plugins, join(paths.tmp, "plugins.old"));
    await rename(next, paths.plugins);
    await eventually(() => events.includes("greeter open new"));
  });

  test("a directory removed and created again at once is watched again", async () => {
    const { logs, state, watch } = await setup({ watchRecheck: "300 millis" });
    await watch();
    // After the check that runs when the watcher starts, so that the next one sees only the result.
    await Bun.sleep(100);
    // Within one check: on ext4 the new directory often gets the inode the old one had.
    await rm(paths.plugins, { recursive: true });
    await mkdir(paths.plugins);
    await Bun.sleep(400);
    await pluginPackage(join(paths.plugins, "reborn"));
    await eventually(async () => (await state("reborn")) === "enabled");
    expect(logs.some(log => log.message === "plugin watcher armed again")).toBe(true);
  });

  test("a system watch that stops on its own is set again", async () => {
    const listeners: WatchListener[] = [];
    const { state, watch } = await setup(
      {},
      {
        files: bun => ({
          ...bun,
          watch: (directory, listener) =>
            Effect.andThen(
              Effect.sync(() => listeners.push(listener)),
              bun.watch(directory, listener)
            ),
        }),
      }
    );
    await watch();
    expect(listeners).toHaveLength(1);
    listeners[0]?.onClose();
    await eventually(() => listeners.length === 2);
    await pluginPackage(join(paths.plugins, "after-close"));
    await eventually(async () => (await state("after-close")) === "enabled");
  });
});
