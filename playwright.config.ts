import { defineConfig, devices } from "@playwright/test";

/**
 * Browser smoke harness for the public marketing site and the admin portal's browser-side reads
 * (Dashboard window switch, Candidates skill filter, Companies deferred metrics).
 *
 * - Locally the suite uses the machine's installed Google Chrome (`channel: "chrome"`).
 * - In CI it uses Playwright's bundled Chromium (`PLAYWRIGHT_CHANNEL=chromium` or CI=true) after
 *   `pnpm exec playwright install --with-deps chromium`; no extra infrastructure is assumed.
 * - admin-web talks to `tests/browser/fake-admin-api.mjs`, a deterministic read-only stand-in for
 *   the NestJS API with no Postgres/Redis dependency. Marketing-web needs no backend at all.
 * - payer-web (the company portal) talks to `tests/browser/fake-payer-api.mjs`, the same kind of
 *   stand-in for the payer API: a signed-in company owner with made-up postings (UI revamp P4).
 */
const ADMIN_PORT = 3003;
const MARKETING_PORT = 3004;
const PAYER_PORT = 3002;
const FAKE_API_PORT = 3101;
const FAKE_PAYER_API_PORT = 3103;

const channel = process.env.PLAYWRIGHT_CHANNEL ?? (process.env.CI ? undefined : "chrome");
const channelOption = channel ? { channel } : {};
/** CI runs the production builds made by the preceding `pnpm build`; local runs use `next dev`. */
const useBuiltServers = process.env.PLAYWRIGHT_USE_BUILD === "1" || Boolean(process.env.CI);

const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
);

export default defineConfig({
  testDir: "./tests/browser",
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    ...channelOption,
    headless: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "marketing-desktop",
      testMatch: /marketing\.spec\.ts/,
      use: { ...devices["Desktop Chrome"], baseURL: `http://localhost:${MARKETING_PORT}` },
    },
    {
      name: "marketing-mobile",
      testMatch: /marketing\.spec\.ts/,
      use: { ...devices["Pixel 7"], baseURL: `http://localhost:${MARKETING_PORT}` },
    },
    {
      // The company portal (UI revamp P4) against tests/browser/fake-payer-api.mjs, at the same
      // 1440px desktop the admin project uses (its postings are rows from 1024px up).
      name: "payer",
      testMatch: /payer\.spec\.ts/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        baseURL: `http://localhost:${PAYER_PORT}`,
      },
    },
    {
      name: "admin",
      testMatch: /admin\.spec\.ts/,
      // 1440px, not Desktop Chrome's 1280px: from 1024px to 1439px the admin sidebar is the
      // collapsible icon rail that widens OVER the page while hovered (globals.css, A1 #2571).
      // In CI the expanded rail covered the click targets ("<aside id=portal-sidebar> subtree
      // intercepts pointer events") and the clicks timed out. At 1440px and up the sidebar is
      // permanent and never overlaps the content, which is what these tests exercise.
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 900 },
        baseURL: `http://localhost:${ADMIN_PORT}`,
      },
    },
  ],
  webServer: [
    {
      command: "node tests/browser/fake-admin-api.mjs",
      url: `http://127.0.0.1:${FAKE_API_PORT}/health`,
      reuseExistingServer: !useBuiltServers,
      timeout: 30_000,
      env: { ...baseEnv, FAKE_ADMIN_API_PORT: String(FAKE_API_PORT) },
    },
    {
      command: "node tests/browser/fake-payer-api.mjs",
      url: `http://127.0.0.1:${FAKE_PAYER_API_PORT}/health`,
      reuseExistingServer: !useBuiltServers,
      timeout: 30_000,
      env: { ...baseEnv, FAKE_PAYER_API_PORT: String(FAKE_PAYER_API_PORT) },
    },
    {
      command: useBuiltServers
        ? "pnpm --filter @badabhai/payer-web start"
        : "pnpm --filter @badabhai/payer-web dev",
      url: `http://localhost:${PAYER_PORT}/login`,
      reuseExistingServer: !useBuiltServers,
      timeout: 240_000,
      env: { ...baseEnv, PAYER_API_URL: `http://127.0.0.1:${FAKE_PAYER_API_PORT}` },
    },
    {
      command: useBuiltServers
        ? "pnpm --filter @badabhai/marketing-web start"
        : "pnpm --filter @badabhai/marketing-web dev",
      url: `http://localhost:${MARKETING_PORT}`,
      reuseExistingServer: !useBuiltServers,
      timeout: 180_000,
      env: baseEnv,
    },
    {
      command: useBuiltServers
        ? "pnpm --filter @badabhai/admin-web start"
        : "pnpm --filter @badabhai/admin-web dev",
      url: `http://localhost:${ADMIN_PORT}/login`,
      reuseExistingServer: !useBuiltServers,
      timeout: 240_000,
      env: { ...baseEnv, ADMIN_API_BASE_URL: `http://127.0.0.1:${FAKE_API_PORT}` },
    },
  ],
});
