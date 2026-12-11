import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests against the local stack (dev server + local Postgres), using the
 * local fallbacks: magic-link auth with the dev link shown, local storage, inline jobs
 * and the local image provider. See README → Tests for the required .env.local values.
 * `pnpm dev` runs Turbopack: webpack dev restarted itself at its heap threshold mid-suite,
 * dropping in-flight requests.
 */
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";

export default defineConfig({
  testDir: "tests/e2e",
  timeout: 300_000,
  expect: { timeout: 30_000 },
  workers: 1, // one dev server and one database: run specs in order
  fullyParallel: false,
  retries: 0,
  reporter: [["list"]],
  globalSetup: "./tests/e2e/global-setup.ts",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: BASE,
    viewport: { width: 1440, height: 1000 },
    actionTimeout: 30_000,
    navigationTimeout: 120_000,
    trace: "off",
  },
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : { command: "NODE_OPTIONS=--max-old-space-size=4096 pnpm dev", url: `${BASE}/login`, reuseExistingServer: true, timeout: 240_000 },
});
