import { defineConfig } from "@playwright/test";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Smoke flows in a real browser: made-up people sign in through the fake
 * Google, make a project, join it, put a big file in the fake Drive, and see
 * an agent's post arrive. Runs against `next start` (run `npm run build`
 * first) in test mode, on a throwaway local database (e2e/global-setup.ts).
 * Never the shared Supabase project.
 */
const ADMIN = process.env.TEST_ADMIN_URL ?? "postgresql://postgres@127.0.0.1:5432/postgres";
export const E2E_DB = ADMIN.replace(/\/[^/]*$/, "/huddle_e2e");
const PORT = Number(process.env.E2E_PORT ?? 3110);
export const FAKE_GOOGLE_DIR = join(tmpdir(), "huddle-e2e-fake-google");

export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  globalSetup: "./e2e/global-setup.ts",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure", screenshot: "only-on-failure" },
  webServer: {
    command: `npx next start -p ${PORT}`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      HUDDLE_TEST_MODE: "1",
      DATABASE_URL: E2E_DB,
      SITE_URL: `http://localhost:${PORT}`,
      HUDDLE_FAKE_GOOGLE_DIR: FAKE_GOOGLE_DIR,
      HUDDLE_FILES_DIR: join(tmpdir(), "huddle-e2e-files"),
      // Nothing listens here: Supabase isn't used in test mode.
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:9",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-mode",
    },
  },
});
