"use server";

import { tr } from "@/i18n/common";
import { cookies, headers } from "next/headers";

import { rateLimit } from "@/lib/ratelimit";
import { clientIp, ipBucket } from "@/lib/security/client-ip";
import { createAnonClient } from "@/lib/supabase/anon";
import { sessionCookieOptions } from "@/lib/supabase/cookies";
import { adminEmailOrUndefined, loginPrefillEmail } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";
import { maySignIn } from "@/lib/people/sign-in";
import { isAdminEmail, safeNextPath } from "@/lib/supabase/routing";
import { normalizeEmail } from "./email-gate";
import { loginGuards, NONCE_COOKIE, NONCE_TTL_MS } from "./login-guard";
import { stampOtpMark } from "./otp-mark";

import type { LoginState } from "./login-state";

/**
 * ADR-0015 — email-OTP login, replacing the magic link.
 *
 * The magic link navigated out of an installed PWA into the browser, so login died on the phone.
 * An OTP is typed *inside* the app: `requestLoginCode` mails a code (Supabase's magic-link template
 * renders `{{ .Token }}`), `verifyLoginCode` exchanges it for a session and stamps the
 * `torrelume-otp-at` freshness cookie. The proxy enforces one code per 7 days (ADR-0015).
 *
 * Two kinds of limit: per caller here (`clientIp`: the hop the trusted proxy wrote), and overall in
 * `login-guard.ts`, which explains why neither a stranger with many addresses nor one who knows the
 * admin's gets far. Nothing in an answer (text, cookie, time it takes) tells whether an address may
 * sign in, except while mail does not work: then the owner has to see it.
 *
 * Who may sign in: the owner (`ADMIN_EMAIL`) and the people the owner let in (ADR-0032 D9).
 */

/**
 * One answer for "code sent", "the last one still works" and "not the admin". Anything else would
 * turn the form into an account-enumeration oracle, so it says what is true of all three.
 */
const GENERIC_SENT = tr(
  "If this address has access, the newest code in its mailbox works. It was sent now or a few minutes ago.",
);

/** For an install that shows the admin's address on the page: nothing to hide, so exactly this. */
const LAST_CODE_WORKS = tr("No new code was sent: the last one still works. Use the newest email.");

const GENERIC_ERROR = tr("Could not send the code. Try again.");

const COOLDOWN = tr("Wait a minute between code requests.");

const CODE_REFUSED = tr("Invalid or expired code. Request a new one.");

/** Says nothing about any account: without `ADMIN_EMAIL` nobody can sign in at all. */
const NOT_SET_UP = tr("This install is not set up yet. Run npm run setup on the server.");

/** A code request is a mail send; unlimited retries spam an inbox. Per caller and address typed. */
const LOGIN_LIMIT_PER_IP = { limit: 5, windowMs: 15 * 60_000 } as const;

/** The code is the guessable half; cap attempts tightly. Per caller and address typed. */
const VERIFY_LIMIT_PER_IP = { limit: 8, windowMs: 15 * 60_000 } as const;

/** Over all addresses one caller types: an office of ten behind one line still gets in. */
const LOGIN_LIMIT_PER_IP_IN_ALL = { limit: 20, windowMs: 15 * 60_000 } as const;
const VERIFY_LIMIT_PER_IP_IN_ALL = { limit: 40, windowMs: 15 * 60_000 } as const;

const RATE_LIMITED = tr("Too many requests. Try again in a few minutes.");

/** The caller's rate-limit key, and the same as a network, or null when the server cannot tell. */
async function caller(): Promise<{ bucket: string; network: string | null }> {
  const ip = clientIp(await headers());
  const bucket = ipBucket(ip);
  return { bucket, network: ip === null ? null : bucket };
}

/** `ADMIN_EMAIL`, or `undefined` after telling the operator why nobody can sign in. */
function configuredAdmin(): string | undefined {
  const admin = adminEmailOrUndefined();
  if (admin === undefined) {
    console.error(
      "torrelume auth: ADMIN_EMAIL is not set, so nobody can sign in. Run: npm run setup",
    );
  }
  return admin;
}

/**
 * The OTP shape Supabase emails; anything else is refused before a call. Supabase mints 6-digit
 * codes by default but longer ones on some projects/configs, so 6–10 digits (the auth server's own
 * range) are accepted and the server never promises a length in the UI.
 */
const parseCode = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const code = raw.replace(/\D/g, "");
  return /^\d{6,10}$/.test(code) ? code : null;
};

export async function requestLoginCode(
  _previous: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const startedAt = Date.now();
  // Before any mail is sent, so a runaway client cannot drain the email quota.
  const { bucket, network } = await caller();
  const typed = normalizeEmail(formData.get("email")) ?? "";
  if (
    !rateLimit(`login:${bucket}`, LOGIN_LIMIT_PER_IP_IN_ALL).ok ||
    !rateLimit(`login:${bucket}:${typed}`, LOGIN_LIMIT_PER_IP).ok
  ) {
    return { status: "error", message: RATE_LIMITED };
  }

  const admin = configuredAdmin();
  if (admin === undefined) return { status: "error", message: NOT_SET_UP };

  // Every browser gets the cookie, whatever it typed; only a sent code makes it count.
  const store = await cookies();
  const nonce = loginGuards.general.nonceFor(store.get(NONCE_COOKIE)?.value);
  store.set(NONCE_COOKIE, nonce, {
    httpOnly: true,
    sameSite: "lax",
    secure: sessionCookieOptions().secure,
    path: "/login",
    maxAge: Math.floor(NONCE_TTL_MS / 1000),
  });

  /** What everybody is told when nothing was sent; the wait hides which reason it was. */
  const asIfSent = async (): Promise<LoginState> => {
    await loginGuards.general.pace("send", startedAt);
    return { status: "code", message: GENERIC_SENT };
  };

  const email = normalizeEmail(formData.get("email"));
  if (email === null || !(await maySignIn(email, admin))) return asIfSent();
  const loginGuard = loginGuards.of(email);
  // An install that prints the admin's address on this page has nothing to hide about that one.
  const openAddress = isAdminEmail(email, loginPrefillEmail());

  if (!loginGuard.maySend(nonce)) {
    // The pause is shorter than a code lives, so there is one in the inbox.
    const joined = loginGuard.joinLast(nonce, network);
    console.warn("torrelume auth: no code sent, the last one still works");
    if (!openAddress) return asIfSent();
    return joined
      ? { status: "code", message: LAST_CODE_WORKS }
      : { status: "error", message: RATE_LIMITED };
  }

  const slot = isAdminEmail(email, admin) ? null : loginGuards.takePeopleSlot(email);
  if (slot !== null && "refused" in slot) {
    loginGuard.notSent();
    if (slot.living) loginGuard.joinLast(nonce, network);
    else console.error("torrelume auth: no code sent, people have used up this hour's codes");
    return asIfSent();
  }

  try {
    // Without cookies: the usual client would set some on this answer only (see `createAnonClient`).
    const { error } = await createAnonClient().auth.signInWithOtp({
      email,
      options: {
        // Only the owner's first sign-in may make an account; the real gate is the
        // `profiles.role = 'admin'` row, which is provisioned separately (docs/01) and checked by
        // getAdminUser(). Everybody else has one since the owner let them in.
        shouldCreateUser: isAdminEmail(email, admin),
        // Deliberately *no* `emailRedirectTo`: with none, Supabase emails the OTP code
        // (the template's `{{ .Token }}`) instead of a link, and the code is typed into the
        // app. A link would drag an installed PWA into the browser — the exact failure ADR-0015
        // replaces.
      },
    });
    if (error !== null) {
      loginGuard.notSent();
      // The raw reason goes to the server log, never to the browser.
      console.error(
        `torrelume auth: signInWithOtp failed — ${error.code ?? "no-code"}: ${error.message}`,
      );
      if (error.code === "over_email_send_rate_limit") {
        // The one refusal that proves no mail was tried. Any other may have cost one.
        slot?.notTried();
        console.error("torrelume auth: the auth server's mail limit for this hour is used up");
      } else slot?.failed();
      const cooldown = typeof error.code === "string" && error.code.includes("rate_limit");
      const slowDown = error.message.includes("60 seconds");
      if (cooldown || slowDown) {
        // The code of a minute ago is in the inbox and still works, so the usual answer is true.
        loginGuard.joinLast(nonce, network);
        return openAddress
          ? { status: "code", message: `${COOLDOWN} ${LAST_CODE_WORKS}` }
          : asIfSent();
      }
      return { status: "error", message: GENERIC_ERROR };
    }
    loginGuard.sent(nonce, network);
    loginGuard.measured("send", startedAt);
    await loginGuard.pace("send", startedAt);
  } catch (error) {
    loginGuard.notSent();
    slot?.failed();
    // Misconfigured environment, network failure: the detail is for the operator only.
    console.error(
      `torrelume auth: could not reach the auth server — ${error instanceof Error ? error.message : "unknown error"}`,
    );
    return { status: "error", message: GENERIC_ERROR };
  }

  return { status: "code", message: GENERIC_SENT };
}

export async function verifyLoginCode(
  _previous: LoginState,
  formData: FormData,
): Promise<LoginState> {
  const startedAt = Date.now();
  const { bucket, network } = await caller();
  const typed = normalizeEmail(formData.get("email")) ?? "";
  if (
    !rateLimit(`login-verify:${bucket}`, VERIFY_LIMIT_PER_IP_IN_ALL).ok ||
    !rateLimit(`login-verify:${bucket}:${typed}`, VERIFY_LIMIT_PER_IP).ok
  ) {
    return { status: "error", message: RATE_LIMITED };
  }

  const admin = configuredAdmin();
  if (admin === undefined) return { status: "error", message: NOT_SET_UP };

  // One answer for a wrong code, a wrong address and a used-up budget.
  const refused = async (): Promise<LoginState> => {
    await loginGuards.general.pace("check", startedAt);
    return { status: "error", message: CODE_REFUSED };
  };

  const email = normalizeEmail(formData.get("email"));
  const code = parseCode(formData.get("code"));
  if (email === null || code === null || !(await maySignIn(email, admin))) return refused();
  const loginGuard = loginGuards.of(email);

  const store = await cookies();
  const nonce = store.get(NONCE_COOKIE)?.value;
  if (!loginGuard.mayCheck(nonce, network)) {
    console.warn(
      "torrelume auth: code not checked, too many attempts (npm run admin:code prints a link)",
    );
    return refused();
  }

  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.verifyOtp({
      type: "email",
      email,
      token: code,
    });
    loginGuard.measured("check", startedAt);
    if (error !== null) {
      // The reason only: enough to see somebody guessing, or a wrong server clock.
      console.warn(`torrelume auth: code refused — ${error.code ?? error.message}`);
      return refused();
    }

    loginGuard.signedIn(nonce);
    loginGuards.peopleSignedIn(email);
    store.set(NONCE_COOKIE, "", { path: "/login", maxAge: 0 });
    stampOtpMark(store);
  } catch (error) {
    console.error(
      `torrelume auth: could not check the code — ${error instanceof Error ? error.message : "unknown error"}`,
    );
    return { status: "error", message: CODE_REFUSED };
  }

  const rawNext = formData.get("next");
  return {
    status: "ok",
    message: "",
    next: safeNextPath(typeof rawNext === "string" ? rawNext : undefined),
  };
}
