import { configDefaults, defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    globalSetup: ["./tests/global-setup.ts"],
    // Browser flows run with Playwright; simulation checkouts carry their own copy of the tests.
    exclude: [...configDefaults.exclude, "e2e/**", "sim-results/**", "local/**", ".claude/worktrees/**"],
    fileParallelism: false,
    testTimeout: 20000,
  },
});
