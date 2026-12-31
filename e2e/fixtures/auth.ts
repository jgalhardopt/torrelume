import { createHmac } from "node:crypto";
import { test as base, expect, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

import { settling } from "./settled";

/**
 * Real admin sessions for e2e, without a password and without a Supabase project
 * being reachable from every machine that runs this suite.
 *
 * Most machines have no Supabase project to run against, so they
 * cannot log in. Rather than mock the session, this fixture mints a *real* one the same way
 * production does — `auth.admin.generateLink({ type: "magiclink" })` returns the same link
 * torrelume emails the admin, and opening it drives the same `/auth/callback` route
 * (`src/app/auth/callback/route.ts`) a clicked email link would. When the three env vars
 * below are absent, every test that depends on `adminPage` is skipped with a clear reason
 * instead of failing.
 */
const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL;
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;

export const authEnvReady = Boolean(ADMIN_EMAIL && SERVICE_ROLE_KEY && SUPABASE_URL);

export const AUTH_SKIP_REASON =
  "no Supabase project configured: set E2E_ADMIN_EMAIL, SUPABASE_SERVICE_ROLE_KEY " +
  "and NEXT_PUBLIC_SUPABASE_URL to run this against a throwaway project";

/**
 * The service-role client the fixture already needs to mint a session, exposed so a spec can
 * clean up after itself. These suites run against a real database (a throwaway one, see
 * e2e/README.md) that is not reset between runs, so anything a test creates it has to remove again — see
 * `admin-flow.spec.ts`, which drops the project it made in a `finally`.
 */
export function serviceClient() {
  if (!authEnvReady) throw new Error(AUTH_SKIP_REASON);
  return createClient(SUPABASE_URL as string, SERVICE_ROLE_KEY as string, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export async function signInAsAdmin(page: Page): Promise<void> {
  if (!authEnvReady) throw new Error(AUTH_SKIP_REASON);

  const supabase = serviceClient();

  const { data, error } = await supabase.auth.admin.generateLink({
    type: "magiclink",
    email: ADMIN_EMAIL as string,
  });

  if (error !== null || !data.properties?.hashed_token) {
    throw new Error(
      `e2e auth fixture: generateLink failed — ${error?.message ?? "no hashed_token in response"}`,
    );
  }

  // The 24 h email-OTP gate (ADR-0015) sits on top of the session: without the
  // freshness mark the proxy bounces every protected path back to /login, and no real email is
  // reachable from a test machine. The mark is a timestamp, not a secret, so minting it here is
  // exactly what the app does on a verified code. No `domain` — Playwright scopes it to the
  // page's own host.
  //
  // Minted *before* the callback navigation: the proxy checks the mark on the very first
  // authenticated request, which is the callback's own redirect to `/`. Added afterwards (as
  // it originally was), the bounce to `/login?next=/` wins the race and `waitForURL("/")`
  // can never observe `/` — every `adminPage` test timed out in setup. The warm-up `goto`
  // gives the cookie jar an origin to scope to (`addCookies` needs `url` or `domain`).
  await page.goto("/login");
  await page.context().addCookies([
    {
      name: "torrelume-otp-at",
      value: String(Date.now()),
      url: page.url(),
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);

  // Same path the email templates use: `/auth/callback?token_hash=…&type=…`, verified
  // server-side by the route (no PKCE cookie, no URL fragment), then redirected to `/sala`.
  const params = new URLSearchParams({
    token_hash: data.properties.hashed_token,
    type: "magiclink",
    // As scripts/admin-code.mjs signs it; an unsigned link is limited like a typed code
    // (src/app/auth/callback/ticket.ts), and this fixture opens one per test.
    sig: createHmac("sha256", SERVICE_ROLE_KEY as string)
      .update(`sign-in-link:v1:${data.properties.hashed_token}`)
      .digest("base64url"),
  });
  await page.goto(`/auth/callback?${params.toString()}`); // relative: resolved against baseURL
  // ADR-0020 decision 8 — signing in lands on the start page, the Sala de controlo.
  await page.waitForURL((url) => url.pathname === "/sala", { timeout: 30_000 }); // a cold start can take >15 s
  // The specs start from the home page (canvas / list), as they did before the Sala existed.
  await page.goto("/");
  await page.waitForURL((url) => url.pathname === "/", { timeout: 30_000 });
}

export const test = base.extend<{ adminPage: Page }>({
  // Named `provide`, not Playwright's usual `use`: eslint's react-hooks plugin mistakes a
  // parameter literally named `use` for the React 19 `use()` hook outside a component.
  adminPage: async ({ page }, provide, testInfo) => {
    if (!authEnvReady) {
      testInfo.skip(true, AUTH_SKIP_REASON);
      return;
    }
    await signInAsAdmin(settling(page));
    await provide(page);
  },
});

export { expect };
