/**
 * What `src/proxy.ts` does in a demo build: nobody signs in. Every browser gets a visitor id and the
 * demo admin's session (`session.ts`), and the pages then check that session as they always do.
 */
import { NextResponse, type NextRequest } from "next/server";

import { sessionCookieOptions } from "../supabase/cookies";
import { isOtpSessionFresh, OTP_COOKIE_NAME, START_PATH } from "../supabase/routing";
import { SANDBOX_IDLE_MS, VISITOR_COOKIE } from "./constants";
import { isDemoPerson, SEE_AS_COOKIE } from "./see-as";
import { DEMO_SESSION_COOKIE, demoSessionCookie } from "./session";
import { mintVisitor, parseVisitor } from "./visitor";

/** Nothing to do here in the demo: the sign-in pages, and guest links (none can be made). */
const SKIPPED = /^\/(?:login|403|auth|share|dev)(?:\/|$)/;
const DAY_SECONDS = 24 * 60 * 60;

export function demoProxy(request: NextRequest, now: number = Date.now()): NextResponse {
  const { pathname } = request.nextUrl;
  // Signing out starts the demo again: a new visitor, with nothing of the old one.
  const leaving = pathname === "/logout";
  const current = request.cookies.get(VISITOR_COOKIE)?.value;
  const visitor =
    !leaving && parseVisitor(current, now) !== null ? (current as string) : mintVisitor(now);

  const flags = sessionCookieOptions();
  const session = demoSessionCookie();
  const mark = request.cookies.get(OTP_COOKIE_NAME)?.value;
  const cookies = [
    // Renewed on every page and action, so it ends with the sandbox: 30 minutes without either.
    {
      name: VISITOR_COOKIE,
      value: visitor,
      options: { ...flags, httpOnly: true, maxAge: SANDBOX_IDLE_MS / 1000 },
    },
    ...(request.cookies.get(DEMO_SESSION_COOKIE)?.value === session
      ? []
      : [
          { name: DEMO_SESSION_COOKIE, value: session, options: { ...flags, maxAge: DAY_SECONDS } },
        ]),
    ...(isOtpSessionFresh(mark, now)
      ? []
      : [
          { name: OTP_COOKIE_NAME, value: String(now), options: { ...flags, maxAge: DAY_SECONDS } },
        ]),
  ];

  // The page rendered by this very request must already see them.
  for (const { name, value } of cookies) request.cookies.set(name, value);
  let response = NextResponse.next({ request });
  if (leaving || SKIPPED.test(pathname)) {
    const target = request.nextUrl.clone();
    // The start page is the owner's: a colleague sent there would be turned away again, for ever.
    const colleague = isDemoPerson(request.cookies.get(SEE_AS_COOKIE)?.value);
    target.pathname = leaving || colleague ? "/" : START_PATH;
    target.search = "";
    response = NextResponse.redirect(target);
  }
  for (const { name, value, options } of cookies) response.cookies.set(name, value, options);
  // A new visit begins as the owner.
  if (leaving) response.cookies.delete(SEE_AS_COOKIE);
  return response;
}
