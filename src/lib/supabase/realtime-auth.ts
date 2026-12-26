import type { SupabaseClient } from "@supabase/supabase-js";

type SessionReader = {
  getSession?: () => Promise<{ data: { session: { access_token?: string } | null } }>;
};

/**
 * Hands the current user's JWT to the Realtime socket BEFORE a channel joins.
 *
 * With the session coming from the auth cookie, supabase-js never forwards it to
 * Realtime (only SIGNED_IN / TOKEN_REFRESHED are forwarded), so `postgres_changes`
 * joined with the publishable key, RLS denied every row and each event arrived as
 * `errors: ["Error 401: Unauthorized"]` with an empty record.
 *
 * Returns `null` synchronously when the client has no auth API (unit-test fakes),
 * so callers can subscribe immediately in that case.
 */
export function ensureRealtimeAuth(client: SupabaseClient<never> | SupabaseClient): Promise<void> | null {
  const auth = (client as unknown as { auth?: SessionReader }).auth;
  if (auth?.getSession === undefined) return null;
  return auth
    .getSession()
    .then(({ data }) => {
      const token = data.session?.access_token;
      if (token) return client.realtime.setAuth(token);
      return undefined;
    })
    .catch(() => undefined);
}
