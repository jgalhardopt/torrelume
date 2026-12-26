import { tr } from "@/i18n/mail";
import "server-only";

/**
 * Correio (ADR-0024 D4) — the gate for the `/api/mail/*` route handlers, the app's first
 * routes authenticated by the admin's **session cookie** (every other `/api/*` route takes a key or
 * a token). The proxy's matcher skips `/api/*`, so nothing has run before the handler; this repeats
 * what the proxy and the Server Actions would have checked:
 *
 *   1. the email-OTP freshness mark (`torrelume-otp-at`, ADR-0015), as the proxy does for pages;
 *   2. `getAdminUser()` — ADMIN_EMAIL **and** `profiles.role = 'admin'`;
 *   3. for a write, the request's `Origin` must be the site's own (Server Actions get this check
 *      from Next; a route handler does not). SameSite=Lax already keeps the cookie off a
 *      cross-site POST; this is the belt over those braces.
 *
 * Returns null when the request may go on, otherwise the response to send (401/403, JSON, no-store).
 */
import { NextResponse, type NextRequest } from "next/server";

import { siteUrl } from "@/lib/supabase/env";
import { isOtpSessionFresh, OTP_COOKIE_NAME } from "@/lib/supabase/routing";
import { getAdminUser } from "@/lib/supabase/session";

const NO_STORE = { "cache-control": "no-store" } as const;

function deny(status: 401 | 403, message: string): NextResponse {
  return NextResponse.json(
    { ok: false, error: { code: "unauthorized", message } },
    { status, headers: NO_STORE },
  );
}

function sameOrigin(candidate: string | null): boolean {
  if (candidate === null) return false;
  try {
    return new URL(candidate).origin === new URL(siteUrl()).origin;
  } catch {
    return false;
  }
}

export async function guardMailRoute(
  request: NextRequest,
  opts: { write?: boolean } = {},
): Promise<NextResponse | null> {
  if (opts.write && !sameOrigin(request.headers.get("origin"))) {
    return deny(403, tr("Request from another origin."));
  }
  if (!isOtpSessionFresh(request.cookies.get(OTP_COOKIE_NAME)?.value, Date.now())) {
    return deny(401, tr("Admin session required."));
  }
  if ((await getAdminUser()) === null) return deny(401, tr("Admin session required."));
  return null;
}
