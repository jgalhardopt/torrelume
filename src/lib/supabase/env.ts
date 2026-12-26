/**
 * Lightweight, lazy environment readers for the Supabase layer.
 *
 * Rules:
 * - Every read is a *function*, never a module-level constant. `next build`
 *   compiles and prerenders this code without real secrets in CI, so nothing
 *   may throw at import time.
 * - `NEXT_PUBLIC_*` names are referenced statically so the bundler can inline
 *   them into the browser bundle. Never read them through a computed key.
 * - No Zod here: `src/lib/contracts` owns schema validation and this module has
 *   to stay importable from the proxy (Node runtime, no app-level deps).
 */

const required = (name: string, value: string | undefined): string => {
  if (value === undefined || value.length === 0) {
    throw new Error(
      `Missing environment variable ${name}. Add it to .env.local (see .env.example) or to the environment of the server.`,
    );
  }
  return value;
};

const optional = (value: string | undefined): string | undefined =>
  value === undefined || value.length === 0 ? undefined : value;

/** Supabase project URL. Public: it ships in the browser bundle. */
export const supabaseUrl = (): string =>
  required("NEXT_PUBLIC_SUPABASE_URL", process.env.NEXT_PUBLIC_SUPABASE_URL);

/** Publishable (anon) key. Public, always paired with RLS. */
export const supabasePublishableKey = (): string =>
  required("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);

/** Service-role key. Server only — never reference this from client code. */
export const supabaseServiceRoleKey = (): string =>
  required("SUPABASE_SERVICE_ROLE_KEY", process.env.SUPABASE_SERVICE_ROLE_KEY);

/** The single admin address (docs/00 §6). */
export const adminEmail = (): string => required("ADMIN_EMAIL", process.env.ADMIN_EMAIL);

/** Non-throwing variant, for code paths that must fail closed instead of crashing. */
export const adminEmailOrUndefined = (): string | undefined => optional(process.env.ADMIN_EMAIL);

/**
 * The address the login page may type in for the visitor. The page is public, so it says who the
 * admin is only when the install asks for it (`LOGIN_PREFILL_EMAIL=1`): fine on a private network,
 * a gift to anyone guessing codes on the open internet.
 */
export const loginPrefillEmail = (): string | undefined =>
  /^(1|true|on|yes)$/i.test((process.env.LOGIN_PREFILL_EMAIL ?? "").trim())
    ? adminEmailOrUndefined()
    : undefined;

/**
 * Whether this install is known to send no mail: the Docker stack passes its SMTP host, or "none".
 * The auth server answers "sent" either way, so the login page would promise a code that never comes.
 */
export const loginMailIsOff = (): boolean => process.env.LOGIN_MAIL_HOST === "none";

/** The variables without which nobody can sign in, by name; empty on a configured install. */
export const missingLoginEnv = (): string[] =>
  Object.entries({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    ADMIN_EMAIL: process.env.ADMIN_EMAIL,
  })
    .filter(([, value]) => optional(value?.trim()) === undefined)
    .map(([name]) => name);

/** Canonical site origin, used to build the magic-link redirect. */
export const siteUrl = (): string =>
  required("NEXT_PUBLIC_SITE_URL", process.env.NEXT_PUBLIC_SITE_URL).replace(/\/+$/, "");

/** True when both public Supabase vars are present; lets the proxy fail closed quietly. */
export const hasPublicSupabaseEnv = (): boolean =>
  optional(process.env.NEXT_PUBLIC_SUPABASE_URL) !== undefined &&
  optional(process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) !== undefined;
