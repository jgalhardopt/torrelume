import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../db/types";
import { sessionCookieOptions } from "./cookies";
import { supabasePublishableKey, supabaseUrl } from "./env";
import { transportOptions } from "./transport";

/**
 * Cookie-backed Supabase client for Server Components, Server Actions and
 * Route Handlers. Publishable key only — RLS still applies.
 *
 * Never cache the returned client: `@supabase/ssr` binds it to the current
 * request's cookie jar, so one client per render is the contract.
 */
export type ServerClientOptions = {
  /**
   * `implicit` for the magic-link request: the emailed link then carries the
   * session in the URL fragment, which `/auth/complete` finishes client-side.
   * Works from any device (no PKCE verifier cookie needed). Default `pkce`.
   */
  readonly flowType?: "pkce" | "implicit";
};

export const createClient = async (
  options: ServerClientOptions = {},
): Promise<SupabaseClient<Database>> => {
  const cookieStore = await cookies();

  return createServerClient<Database>(supabaseUrl(), supabasePublishableKey(), {
    ...transportOptions(),
    ...(options.flowType ? { auth: { flowType: options.flowType } } : {}),
    // Secure (production only) + SameSite=Lax; see `cookies.ts` for the httpOnly note.
    cookieOptions: sessionCookieOptions(),
    cookies: {
      getAll: () => cookieStore.getAll(),
      setAll: (cookiesToSet) => {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Server Components cannot write cookies. `src/proxy.ts` refreshes the
          // session on every navigation, so dropping the write here is safe.
        }
      },
    },
  });
};
