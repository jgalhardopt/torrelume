/**
 * Pure routing/authorisation helpers shared by `src/proxy.ts` and the session
 * layer. Kept free of `next/headers`, Supabase and `process.env` reads so it
 * stays trivially unit-testable and safe to import from the proxy.
 */

/** Case- and whitespace-insensitive comparison against the single admin address. */
export const isAdminEmail = (email: string | null | undefined, admin: string | null | undefined): boolean => {
  if (typeof email !== "string" || typeof admin !== "string") return false;
  const left = email.trim().toLowerCase();
  const right = admin.trim().toLowerCase();
  return left.length > 0 && right.length > 0 && left === right;
};

/**
 * ADR-0020 decision 8 — the start page: where the owner lands after signing in when no
 * deep link asks for another page. `/` itself is unchanged (canvas or list, `?view=`).
 */
export const START_PATH = "/sala";

/**
 * Sanitises the `?next=` parameter the proxy adds when it bounces a deep link
 *: the page to open after sign-in. Only a same-origin *relative* path is
 * ever honoured; everything else collapses to the start page.
 *
 * A bare `/` is the start page too: `next=/` means "a visit to the app's root",
 * never a deep link. Any other path, `/?view=list` included, wins (the proxy
 * now keeps the query when it bounces, `bounceNextPath`).
 *
 * A bare `^\/(?!\/)` test is not enough: the WHATWG URL parser folds backslashes
 * into slashes for http(s), so `new URL("/\\evil.com", origin)` resolves to
 * `https://evil.com/` — an open redirect that walks straight past that check.
 * Backslashes, control characters, whitespace and protocol-relative forms are
 * therefore all rejected outright.
 */
export const safeNextPath = (next: string | null | undefined): string => {
  if (typeof next !== "string" || next.length === 0 || next.length > 512) return START_PATH;
  if (!next.startsWith("/")) return START_PATH;
  if (next.startsWith("//")) return START_PATH;
  if (/[\\\s\u0000-\u001f\u007f]/.test(next)) return START_PATH;
  if (next === "/") return START_PATH;
  return next;
};

/**
 * The `?next=` the proxy writes when it bounces a page to `/login`: the path *and*
 * its query, so `/?view=list` comes back as the list and not as the bare root (which reads as the
 * start page). Only a value `safeNextPath` would keep as it is; anything else (too long, or
 * a query it would reject) falls back to the bare path, as before.
 */
export const bounceNextPath = (pathname: string, search: string): string => {
  const withQuery = `${pathname}${search}`;
  return safeNextPath(withQuery) === withQuery ? withQuery : pathname;
};

/** What the proxy knows about the caller. `null` means no valid session cookie. */
export type RouteUser = {
  readonly id: string;
  readonly email: string | null;
  readonly isAdmin: boolean;
} | null;

export type RouteDecision =
  | { readonly kind: "allow" }
  | { readonly kind: "redirect"; readonly to: "/login" | "/403" | "/" };

const ALLOW: RouteDecision = { kind: "allow" };

/**
 * Pages for the people the owner let in (ADR-0032), by first path segment. Everything else is the
 * owner's: a page is closed to them until it is listed here **and** asks `getPerson()` itself.
 * The empty segment is `/`: the canvas, the list and the project panel.
 */
const MEMBER_PATHS: ReadonlySet<string> = new Set(["", "calendario", "contactos", "search"]);

export const isMemberPath = (
  pathname: string,
  paths: ReadonlySet<string> = MEMBER_PATHS,
): boolean => paths.has(pathname.split("/")[1] ?? "");

/**
 * Paths that never require an admin session.
 * - `/login`, `/logout`, `/403` — the auth surface itself
 * - `/auth/*`            — magic-link callback
 * - `/share/*`           — guest token pages (own auth, docs/00 §6)
 * - `/api/*`             — route handlers authenticate per request
 * - `/_next/*`, `/favicon.ico`, `/monitoring` — framework + assets
 */
// `/logout` too: a non-admin on /403, or an admin whose code ran out, was bounced away
// from it and could never sign out.
const PUBLIC_EXACT = new Set([
  "/login",
  "/logout",
  "/403",
  "/favicon.ico",
  "/robots.txt",
  "/sitemap.xml",
]);
const PUBLIC_PREFIXES = ["/login/", "/auth/", "/share/", "/api/", "/_next/"] as const;

const hasFileExtension = (pathname: string): boolean => {
  const lastSegment = pathname.slice(pathname.lastIndexOf("/") + 1);
  return lastSegment.includes(".");
};

export const isPublicPath = (pathname: string): boolean => {
  const path = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  if (PUBLIC_EXACT.has(path)) return true;
  if (PUBLIC_PREFIXES.some((prefix) => `${path}/`.startsWith(prefix))) return true;
  return hasFileExtension(path);
};

/**
 * The whole routing decision of the proxy, as a pure function.
 *
 * Unauthenticated → `/login`. Authenticated but not the admin → `/403`, except on the pages for other
 * people, which check for themselves who asks (`getPerson()`), and on the start page, which sends them home.
 * The proxy only checks the email against `ADMIN_EMAIL`; the authoritative
 * check (email **and** `profiles.role = 'admin'`) lives in `getAdminUser()`.
 */
export const decideRoute = (
  pathname: string,
  user: RouteUser,
  memberPaths?: ReadonlySet<string>,
): RouteDecision => {
  if (isPublicPath(pathname)) return ALLOW;
  if (user === null) return { kind: "redirect", to: "/login" };
  if (!user.isAdmin && !isMemberPath(pathname, memberPaths)) {
    // The start page is the owner's (mail, approvals, agents). Theirs is the home page.
    return { kind: "redirect", to: pathname === START_PATH ? "/" : "/403" };
  }
  return ALLOW;
};

/* -------------------------------------------------------------------------- */
/* The email-OTP gate (ADR-0015): 7 days                                      */
/* -------------------------------------------------------------------------- */

export const OTP_COOKIE_NAME = "torrelume-otp-at";
/** 7 days (ADR-0015, amended). */
export const OTP_SESSION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Is the admin's OTP mark fresh? The cookie stores the epoch millis of the last successful
 * code check; the proxy treats a missing, unparseable or stale mark exactly like "not
 * authenticated", which forces one email-OTP round every 7 days (ADR-0015). The browser
 * drops the cookie on its own after the same window — this check is the belt over those braces,
 * and the whole gate is a freshness marker, not a secret.
 */
/**
 * How far in the future a mark may be (clock skew) before it is refused. It used to be
 * the whole window, which was harmless at 24 h but would let a 7-day window stretch to 14.
 */
export const OTP_FUTURE_SKEW_MS = 60 * 60 * 1000;

export const isOtpSessionFresh = (value: string | null | undefined, now: number): boolean => {
  if (typeof value !== "string" || value.length === 0) return false;
  const at = Number(value);
  if (!Number.isFinite(at) || at <= 0) return false;
  return now - at < OTP_SESSION_MS && at - now < OTP_FUTURE_SKEW_MS;
};
