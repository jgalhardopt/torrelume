import { tr } from "@/i18n/mail";
import "server-only";

/**
 * ADR-0026 D2.3, A3 — the gate on the owner's mail-window decisions: an admin session **and**
 * a fresh email-OTP mark, "the same gate as the Correio routes" (`src/lib/mail/route-guard.ts`).
 *
 * The proxy already bounces a page load without a fresh mark, and a Server Action is a POST to a
 * page path, so it passes the proxy too. This repeats the check inside the action itself: opening a
 * window lets mail text leave torrelume (fact 3 of the ADR), so the action must not depend on the
 * proxy's matcher staying as it is. "Fresh" is the house mark (`OTP_SESSION_MS`, 7 days, ADR-0015);
 * A3 records that no shorter window was added for this.
 */
import { cookies } from "next/headers";

import { isOtpSessionFresh, OTP_COOKIE_NAME } from "@/lib/supabase/routing";
import { getAdminUser, type SessionUser } from "@/lib/supabase/session";

export type FreshAdmin =
  | { readonly ok: true; readonly user: SessionUser }
  | { readonly ok: false; readonly message: string };

export const STALE_OTP = tr("Confirm the emailed code again (the session needs a recent code).");
export const NOT_ADMIN = tr("Admin session required.");

export async function requireFreshAdmin(now: number = Date.now()): Promise<FreshAdmin> {
  const jar = await cookies();
  if (!isOtpSessionFresh(jar.get(OTP_COOKIE_NAME)?.value, now)) {
    return { ok: false, message: STALE_OTP };
  }
  const user = await getAdminUser();
  return user === null ? { ok: false, message: NOT_ADMIN } : { ok: true, user };
}
