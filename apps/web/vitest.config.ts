import { fileURLToPath } from "node:url";
import { defineVitestConfig } from "@nuxt/test-utils/config";

// The fixture plugin ships a dashboard layer: the tests prove that the host picks it up.
process.env.NTPLATFORM_PLUGINS_DIR ??= fileURLToPath(new URL("./tests/fixtures/plugins", import.meta.url));

export default defineVitestConfig({
  test: {
    environment: "nuxt",
    include: ["tests/unit/**/*.test.ts"],
  },
});
