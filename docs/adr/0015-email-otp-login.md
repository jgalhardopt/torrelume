# ADR-0015: sign-in with a code by e-mail

Status: accepted, September 2026

**Context.** On a phone, a sign-in link opens the browser, not the installed app, so the app could not be signed in to.

**Decision.** Supabase Auth sends a one-time code. You type it into the app, and a Server Action exchanges it for the session, so
the installed app is never left. Requests and attempts are rate-limited, and the answer never says whether an address
exists. After a successful code, the cookie `torrelume-otp-at` records the time. A protected page without a fresh mark sends you back
to the sign-in page, even when the Supabase session is still valid.

**The mark is a freshness timestamp, not a secret.** The session is the authentication; the mark only decides when the next
code is due.

## Amendment

The mark lasts **seven days**, and a mark from the future is accepted only within an hour of clock skew. Codes have eight
digits and live ten minutes on the bundled stack. `LOGIN_CODE_LENGTH` tells the app how long they are: from eight digits up, ten
more browsers may try a living code, so that a stranger who asks for codes in your name cannot lock you out. With fewer digits, or
when the length is unknown, they may not, and `npm run admin:code` is the way in during such an attack. Failed checks are also
limited per day.

## Consequences

There is no password to steal, and access to your mailbox is access to the app. Someone who can read the session cookies can
also forge the mark, so it is no defense against a stolen session. A passkey or an authenticator app as a real second
factor is on the [roadmap](../../ROADMAP.md).
