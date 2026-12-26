// The API's bundle inlines every cache backend: an optional one must stay behind an `import()`.
import { expect, test } from "bun:test";
import { join } from "node:path";
import { inlinedModules } from "./bundle";
import { root } from "./packages";
import { OPTIONAL_BACKENDS } from "./scenarios";

test("the API bundle inlines the optional backends lazily", async () => {
  const modules = await inlinedModules(join(root, "apps", "api", "src", "index.ts"));
  const optional = modules.filter(({ packageName }) =>
    OPTIONAL_BACKENDS.some(pattern => pattern.test(packageName ?? ""))
  );
  // The bundle carries the Redis backend; the check would pass vacuously without it.
  expect(optional.map(({ packageName }) => packageName)).toContain("@neotamia/ntplatform-cache-redis");
  expect(optional.filter(({ lazy }) => !lazy).map(({ path }) => path)).toEqual([]);
  // What else is inlined, for whoever weighs `--external` against inlining.
  const packages = new Set(modules.map(({ packageName }) => packageName ?? "(entry)"));
  console.info(`API bundle inlines: ${[...packages].toSorted().join(", ")}`);
});
