// The API's bundle leaves every optional backend out: the image installs only the chosen ones.
import { expect, test } from "bun:test";
import { api, apiBundle, buildApi, inlinedModules } from "./bundle";
import { OPTIONAL_BACKENDS } from "./scenarios";

test("the API bundle inlines no optional backend", async () => {
  buildApi();
  const modules = await inlinedModules(apiBundle, api);
  const packages = new Set(modules.map(({ packageName }) => packageName ?? "(unknown)"));
  // The check would pass on an empty list: the bundle does carry the API and the memory backend.
  expect([...packages]).toEqual(
    expect.arrayContaining(["@neotamia/ntplatform-api", "@neotamia/ntplatform-cache-memory"])
  );
  expect([...packages].filter(name => OPTIONAL_BACKENDS.some(pattern => pattern.test(name)))).toEqual([]);
  console.info(`API bundle inlines: ${[...packages].toSorted().join(", ")}`);
});
