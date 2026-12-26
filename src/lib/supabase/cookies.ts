/**
 * One definition of the Supabase auth-cookie flags, shared by the server client and the
 * proxy so they cannot drift.
 *
 * `secure` is on in production only: over plain `http://localhost` a `Secure` cookie is dropped by
 * the browser and local login would silently stop working. `sameSite: "lax"` keeps the magic-link
 * redirect working while blocking cross-site POSTs. `httpOnly` is deliberately left false —
 * `@supabase/ssr`'s browser client reads the session cookie via `document.cookie` to re-authorise
 * the Realtime socket (see `client.ts`), so making it HttpOnly would break live updates.
 */
export type SessionCookieOptions = {
  readonly path: string;
  readonly sameSite: "lax";
  readonly secure: boolean;
};

export const sessionCookieOptions = (
  isProduction: boolean = process.env.NODE_ENV === "production",
  siteUrl: string | undefined = process.env.NEXT_PUBLIC_SITE_URL,
): SessionCookieOptions => ({
  path: "/",
  sameSite: "lax",
  // A browser drops a Secure cookie on a plain-http address that is not localhost, so an install on
  // `http://192.168.1.10:3000` could never sign in. Only an explicit http:// site URL turns it off.
  secure: isProduction && !(siteUrl ?? "").trim().toLowerCase().startsWith("http://"),
});
