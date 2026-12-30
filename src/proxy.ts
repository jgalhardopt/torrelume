import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { DEMO_MODE } from "@/lib/demo/flag";
import { demoProxy } from "@/lib/demo/proxy";
import { sessionCookieOptions } from "@/lib/supabase/cookies";
import { transportOptions } from "@/lib/supabase/transport";
import { adminEmailOrUndefined, hasPublicSupabaseEnv } from "@/lib/supabase/env";
import {
  bounceNextPath,
  decideRoute,
  isAdminEmail,
  isMemberPath,
  isOtpSessionFresh,
  isPublicPath,
  OTP_COOKIE_NAME,
  type RouteUser,
} from "@/lib/supabase/routing";

/**
 * Next 16 renamed the `middleware` file convention to `proxy` (the old name
 * still compiles but logs a deprecation warning, and having both files is a
 * build error). Proxy runs on the Node.js runtime by default in 16, so plain
 * `process.env` reads work at request time instead of being inlined at build.
 *
 * Responsibilities:
 *  1. refresh the Supabase auth cookies on every navigation;
 *  2. apply `decideRoute()` — the routing decision itself is a pure function in
 *     `src/lib/supabase/routing.ts` and is unit-tested there.
 *
 * The admin check here is the cheap one (email vs `ADMIN_EMAIL`). The
 * authoritative check, which also requires `profiles.role = 'admin'`, runs in
 * `getAdminUser()` inside the protected pages.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  if (DEMO_MODE) return demoProxy(request);
  const { pathname } = request.nextUrl;

  // Fail closed but never crash: without Supabase env there is no session to
  // read, so every protected path bounces to /login.
  if (!hasPublicSupabaseEnv()) {
    // The component galleries need no session and no database, so they open on a clean clone.
    if (process.env.NODE_ENV === "development" && pathname.startsWith("/dev/")) {
      return NextResponse.next({ request });
    }
    return applyDecision(request, NextResponse.next({ request }), decideRoute(pathname, null));
  }

  // `response` is rebuilt whenever Supabase rotates the tokens so the refreshed
  // cookies reach both the browser and the downstream render.
  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "",
    {
      ...transportOptions(),
      // Same flags as the server client, so a refresh written here is never dropped.
      cookieOptions: sessionCookieOptions(),
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet) => {
          for (const { name, value } of cookiesToSet) {
            request.cookies.set(name, value);
          }
          response = NextResponse.next({ request });
          for (const { name, value, options } of cookiesToSet) {
            response.cookies.set(name, value, options);
          }
        },
      },
    },
  );

  const { data, error } = await supabase.auth.getUser();
  const authUser = error === null ? data.user : null;

  const user: RouteUser =
    authUser === null
      ? null
      : {
          id: authUser.id,
          email: authUser.email ?? null,
          isAdmin: isAdminEmail(authUser.email, adminEmailOrUndefined()),
        };

  // ADR-0015 — the email-OTP gate: even a valid admin session must have proved the
  // email code in the last 7 days (`OTP_SESSION_MS`). The mark is a freshness cookie, not a secret — the session
  // itself is the real authentication. Public paths (the login page included) never need it.
  if (
    user !== null &&
    (user.isAdmin || isMemberPath(pathname)) &&
    !isPublicPath(pathname) &&
    !isOtpSessionFresh(request.cookies.get(OTP_COOKIE_NAME)?.value, Date.now())
  ) {
    const target = request.nextUrl.clone();
    target.pathname = "/login";
    target.search = "";
    // The query too: `/?view=list` used to come back as `/` (the start page).
    target.searchParams.set("next", bounceNextPath(pathname, request.nextUrl.search));
    return bounce(request, response, target);
  }

  return applyDecision(request, response, decideRoute(pathname, user));
}

const applyDecision = (
  request: NextRequest,
  response: NextResponse,
  decision: ReturnType<typeof decideRoute>,
): NextResponse => {
  if (decision.kind === "allow") return response;

  const target = request.nextUrl.clone();
  target.pathname = decision.to;
  target.search = "";
  if (decision.to === "/login" && !isPublicPath(request.nextUrl.pathname)) {
    target.searchParams.set(
      "next",
      bounceNextPath(request.nextUrl.pathname, request.nextUrl.search),
    );
  }

  return bounce(request, response, target);
};

/**
 * Send the browser to `target` (the login page, /403), carrying any auth cookies
 * Supabase just rotated (the code-expiry bounce used to drop them).
 *
 * A Server Action (a POST with the `next-action` header) cannot be answered with a 307: `fetch`
 * follows it, the login page comes back as HTML or as `{}`, and the client throws "An unexpected
 * response was received from the server." — what a signed-in user would see once the session had
 * run out with a tab still open. Next's own answer to an action that redirects is an
 * `x-action-redirect` header on an empty `text/plain` body; the client then does a full navigation
 * there, and the action never ran.
 */
const bounce = (request: NextRequest, response: NextResponse, target: URL): NextResponse => {
  const out = request.headers.has("next-action")
    ? new NextResponse(null, {
        status: 200,
        headers: {
          "x-action-redirect": `${target.pathname}${target.search};replace`,
          "content-type": "text/plain",
          "cache-control": "no-store",
        },
      })
    : NextResponse.redirect(target);
  for (const cookie of response.cookies.getAll()) {
    out.cookies.set(cookie);
  }
  return out;
};

export const config = {
  matcher: [
    /*
     * Everything except:
     *  - /api/*        route handlers authenticate per request (docs/00 §6)
     *  - /_next/static, /_next/image  build output
     *  - any path whose last segment has an extension (favicon.ico, *.svg, …)
     * /login, /auth/*, /403 and /share/* still pass through so their session
     * cookies get refreshed; `decideRoute()` lets them render.
     */
    "/((?!api(?:/|$)|_next/static|_next/image|.*\\.[^/]*$).*)",
  ],
};
