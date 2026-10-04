import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests live in `e2e/`. The app must be running at
 * http://localhost:3001 — `webServer` below starts it for you, or set
 * PLAYWRIGHT_SKIP_WEBSERVER=1 and run `npm run dev` in another terminal.
 */
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3001",
    trace: "on-first-retry",
    screenshot: "only-on-failure",
  },
  projects: [
    // Browser journey(s) in e2e/.
    // `next dev` compiles each page on first request, so allow for that here;
    // against a production build (CI) these limits are never approached.
    {
      name: "chromium",
      testDir: "./e2e",
      timeout: 120_000,
      expect: { timeout: 30_000 },
      use: { ...devices["Desktop Chrome"], navigationTimeout: 60_000 },
    },
    // HTTP-only tests against the real server and database: no browser, no mocks.
    // A cold `next dev` compiles the login and admin routes on first use, which
    // can take longer than the 30s default inside beforeAll.
    { name: "api", testDir: "./tests/api", testMatch: "**/*.spec.ts", timeout: 90_000 },
  ],
  webServer: process.env.PLAYWRIGHT_SKIP_WEBSERVER
    ? undefined
    : {
        command: "npm run dev",
        url: "http://localhost:3001",
        reuseExistingServer: !process.env.CI,
        timeout: 180_000,
      },
});
