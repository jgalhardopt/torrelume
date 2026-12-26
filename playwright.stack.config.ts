import { defineConfig, devices } from "@playwright/test";

/** The Docker stack, started by `npm run setup -- compose` before this runs (see the CI job). */
export default defineConfig({
  testDir: "./e2e",
  testMatch: "stack.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 120_000,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    ...devices["Desktop Chrome"],
    baseURL: process.env.STACK_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
  },
});
