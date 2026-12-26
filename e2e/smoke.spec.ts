import { expect, test } from "@playwright/test";
import { test as authTest } from "./fixtures/auth";

/**
 * The always-on tier: no Supabase project required, so
 * these run in CI on every PR, unauthenticated — except the component gallery, which is behind
 * the sign-in and runs as the admin when the auth fixture has a project to sign in to.
 */

/** The same settings the login page looks for (`missingLoginEnv()`). */
const isSetUp = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"].every(
  (name) => (process.env[name] ?? "") !== "",
);

test("/login asks for the address, or says that the install is not set up", async ({ page }) => {
  await page.goto("/login");
  await expect(page).toHaveTitle(/Torrelume/);
  await expect(page.getByRole("heading", { name: "Torrelume" })).toBeVisible();
  if (isSetUp) {
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByRole("button", { name: /Enviar código/ })).toBeVisible();
  } else {
    await expect(page.getByRole("alert").filter({ hasText: "npm run setup" })).toBeVisible();
    await expect(page.getByText("NEXT_PUBLIC_SUPABASE_URL", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveCount(0);
  }
});

test("/ redirects an anonymous visitor to /login", async ({ page }) => {
  await page.goto("/");
  // `src/proxy.ts` (Next 16's middleware) treats every non-public path as protected and
  // redirects a sessionless visitor before the page even renders — regardless of whether
  // Supabase env is configured (`decideRoute()`, unit-tested in src/lib/supabase/routing.ts).
  await expect(page).toHaveURL(/\/login(\?.*)?$/);
  await expect(page.getByRole("heading", { name: "Torrelume" })).toBeVisible();
  await expect(page.getByTestId("master-list")).toHaveCount(0);
});

test("/api/health responds with a JSON status", async ({ request }) => {
  const response = await request.get("/api/health");
  expect([200, 503]).toContain(response.status());
  expect(response.headers()["content-type"]).toContain("application/json");

  const body = (await response.json()) as { status: string; checks: unknown[] };
  expect(typeof body.status).toBe("string");
  expect(Array.isArray(body.checks)).toBe(true);
});

// `/dev/components` is behind the sign-in like every other non-public path
// (`src/proxy.ts`), so the gallery is checked as the admin, through the auth fixture. Without a
// Supabase project the fixture skips it with its own reason (e2e/fixtures/auth.ts).
authTest("/dev/components renders the component gallery", async ({ adminPage: page }) => {
  await page.goto("/dev/components");
  await expect(page).toHaveURL(/\/dev\/components$/);
  // The galleries are a tool for developers: English in every instance.
  await expect(page.getByRole("heading", { level: 1, name: "Component gallery" })).toBeVisible();
});
