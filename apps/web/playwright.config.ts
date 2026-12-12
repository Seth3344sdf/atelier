import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests against the local stack (dev server + local Postgres), using the
 * local fallbacks: magic-link auth with the dev link shown, local storage, inline jobs
 * and the local image provider. See README → Tests for the required .env.local values.
 * The suite starts its own dev server on port 3100 with every AI provider forced to the local
 * fallback, so a run never reuses a dev server that has real fal.ai or Claude keys and never
 * spends credit. (Real environment variables win over .env.local in Next.js.)
 * `pnpm dev` runs Turbopack: webpack dev restarted itself at its heap threshold mid-suite,
 * dropping in-flight requests. Turbopack dev does the same at its threshold, which a 4 GB heap
 * reached around test 34 of 68 once the suite grew in wave 4, so the e2e server gets 8 GB.
 */
/** E2E_PORT lets two runs (for example two agents) each use their own server. */
const PORT = Number(process.env.E2E_PORT ?? 3100);
const BASE = process.env.E2E_BASE_URL ?? `http://localhost:${PORT}`;
/** One build folder per port: two servers writing to the same folder overwrite each other's files. */
const DIST = PORT === 3100 ? ".next-e2e" : `.next-e2e-${PORT}`;
const LOCAL_ONLY = `APP_URL=${BASE} IMAGE_PROVIDER=local LLM_PROVIDER=local EMBEDDING_PROVIDER=local NEXT_TELEMETRY_DISABLED=1 NEXT_DIST_DIR=${DIST}`;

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
    : {
        command: `${LOCAL_ONLY} NODE_OPTIONS=--max-old-space-size=8192 pnpm exec next dev --turbopack -p ${PORT}`,
        url: `${BASE}/login`,
        reuseExistingServer: false,
        timeout: 240_000,
      },
});
