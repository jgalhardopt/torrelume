import { defineConfig, devices } from "@playwright/test";

/** Dedicated e2e port so a stray dev server on 3000 is never mistaken for the app. */
const PORT = Number(process.env.E2E_PORT ?? 3311);
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://127.0.0.1:${PORT}`;

/**
 * The instance the specs assert: Portuguese, in Lisbon, with neutral names (the unit tests pin the
 * same one, `src/test/setup.ts`). The Atlas and voice values only switch those controls on: the specs
 * answer every such request in the browser, and nothing listens on the address. A real value in the
 * environment wins, except for the language and names, which the assertions depend on, and the site
 * address, which is where this config serves the app.
 */
const INSTANCE = {
  APP_LOCALE: "pt",
  APP_TIMEZONE: "Europe/Lisbon",
  APP_NAME: "Torrelume",
  OWNER_NAME: "Alex",
  DEV_GALLERY: "1",
} as const;
const STAND_INS = {
  ATLAS_API_URL: "http://127.0.0.1:9",
  ATLAS_API_KEY: "e2e",
  GEMINI_VOICE_API_KEY: "e2e",
} as const;

/**
 * Playwright's `webServer` already inherits `process.env` by default, but the auth
 * (e2e/fixtures/auth.ts) and realtime (e2e/realtime.spec.ts) specs need the *built* app to see
 * the same Supabase/ingest env the test process does — this makes that explicit rather than
 * relying on the default. `undefined` values are dropped: `child_process.spawn` rejects them.
 */
const forwardedEnv = Object.fromEntries(
  Object.entries(process.env).filter(([, value]) => value !== undefined),
) as Record<string, string>;

export default defineConfig({
  testDir: "./e2e",
  // The demo is another build and the Docker stack another install: each has its own config
  // (`playwright.demo.config.ts`, `playwright.stack.config.ts`).
  testIgnore: ["demo.spec.ts", "stack.spec.ts"],
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1, // auth fixture mints one magic link per test; a second generateLink for the same user invalidates the first
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL,
    // A gateway with a certificate of its own (e2e/README.md): Node reads this variable, the browser does not.
    ignoreHTTPSErrors: process.env.NODE_EXTRA_CA_CERTS !== undefined,
    trace: "on-first-retry",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: `npm run build && npx next start --port ${PORT}`,
        url: baseURL,
        reuseExistingServer: false,
        timeout: 300_000, // the build is part of it
        env: { ...STAND_INS, ...forwardedEnv, ...INSTANCE, NEXT_PUBLIC_SITE_URL: baseURL },
      },
});
