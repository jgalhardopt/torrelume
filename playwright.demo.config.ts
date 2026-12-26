import { defineConfig, devices } from "@playwright/test";

/**
 * The demo's own end-to-end run: `npx playwright test --config playwright.demo.config.ts`.
 * It builds and starts the demo (`scripts/demo.mjs`), which needs no service and no account.
 * `DEMO_URL` tests one that is already running.
 */
const PORT = Number(process.env.DEMO_PORT ?? 4010);
const baseURL = process.env.DEMO_URL ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "demo.spec.ts",
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 1 : 2,
  reporter: process.env.CI ? "github" : "list",
  // No trace: it puts a script into every frame, and the sandboxed one of a mail message blocks it
  // with a console error, which these tests do not accept.
  use: { baseURL, trace: "off", screenshot: "only-on-failure", locale: "en-US" },
  projects: [
    {
      name: "desktop",
      use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } },
    },
    {
      name: "phone",
      grep: /@phone/,
      use: { ...devices["Pixel 7"], viewport: { width: 390, height: 844 } },
    },
  ],
  ...(process.env.DEMO_URL === undefined
    ? {
        webServer: {
          command: `node scripts/demo.mjs --port ${PORT}`,
          url: `${baseURL}/api/health`,
          reuseExistingServer: false,
          timeout: 300_000,
        },
      }
    : {}),
});
