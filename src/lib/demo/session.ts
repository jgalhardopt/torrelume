/**
 * The demo's sign-in: one invented admin whose session the proxy puts in every visitor's cookies.
 *
 * The access token has the three parts of a JWT so supabase-js can read its expiry, but its
 * signature is the word "demo": no key was used, so a real Supabase Auth server refuses it. Only
 * `store/fetch.ts`, which exists in demo builds alone, accepts it.
 */
import { DEMO_ADMIN_EMAIL } from "./constants";
import { DEMO_SUPABASE_URL } from "./flag";

const base64url = (text: string): string => Buffer.from(text, "utf8").toString("base64url");

/** 2100-01-01: supabase-js never tries to refresh the session. */
const EXPIRES_AT = 4_102_444_800;
const TOKEN_SUBJECT = "00000000-0000-4000-8000-000000000001";

export const DEMO_ACCESS_TOKEN = [
  base64url(JSON.stringify({ alg: "HS256", typ: "JWT" })),
  base64url(
    JSON.stringify({
      sub: TOKEN_SUBJECT,
      aud: "authenticated",
      role: "authenticated",
      email: DEMO_ADMIN_EMAIL,
      iat: 0,
      exp: EXPIRES_AT,
    }),
  ),
  base64url("demo"),
].join(".");

/** What Supabase Auth's `/user` answers: the owner, or the colleague the visitor chose to see as. */
export const demoUser = (id: string, email: string = DEMO_ADMIN_EMAIL) => ({
  id,
  aud: "authenticated",
  role: "authenticated",
  email,
  app_metadata: { provider: "email", providers: ["email"] },
  user_metadata: {},
  identities: [],
  created_at: "2026-01-01T00:00:00Z",
});

/** The cookie `@supabase/ssr` reads: its name comes from the project URL's first label. */
export const DEMO_SESSION_COOKIE = `sb-${new URL(DEMO_SUPABASE_URL).hostname.split(".")[0]}-auth-token`;

export const demoSessionCookie = (): string =>
  `base64-${base64url(
    JSON.stringify({
      access_token: DEMO_ACCESS_TOKEN,
      token_type: "bearer",
      expires_in: 3600,
      expires_at: EXPIRES_AT,
      refresh_token: "demo",
      user: demoUser(TOKEN_SUBJECT),
    }),
  )}`;
