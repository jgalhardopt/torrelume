import "server-only";

import { createClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../db/types";
import { supabasePublishableKey, supabaseUrl } from "./env";
import { transportOptions } from "./transport";

/**
 * A client without a session: publishable key, and no cookie is read or written.
 *
 * For asking the auth server to send a sign-in code. `@supabase/ssr` always uses the PKCE flow, which
 * sets code-verifier cookies; on an answer that must look the same for every address they would mark
 * the admin's. A typed code needs no verifier.
 */
export const createAnonClient = (): SupabaseClient<Database> =>
  createClient<Database>(supabaseUrl(), supabasePublishableKey(), {
    ...transportOptions(),
    auth: {
      flowType: "implicit",
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
