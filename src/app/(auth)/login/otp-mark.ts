import { sessionCookieOptions } from "@/lib/supabase/cookies";
import { OTP_COOKIE_NAME, OTP_SESSION_MS } from "@/lib/supabase/routing";

interface CookieStore {
  set(name: string, value: string, options: Record<string, unknown>): unknown;
}

/**
 * Stamps the freshness mark (`OTP_SESSION_MS`, 7 days). Not a secret: it only gates *when* the next
 * code is due; the Supabase session is the authentication. `secure` as for the session cookies: on a
 * plain-http install a Secure mark is dropped and the sign-in never ends.
 */
export function stampOtpMark(store: CookieStore): void {
  store.set(OTP_COOKIE_NAME, String(Date.now()), {
    httpOnly: true,
    sameSite: "lax",
    secure: sessionCookieOptions().secure,
    path: "/",
    maxAge: Math.floor(OTP_SESSION_MS / 1000),
  });
}
