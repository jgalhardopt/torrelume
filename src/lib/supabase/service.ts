import "server-only";

import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../db/types";
import { supabaseServiceRoleKey, supabaseUrl } from "./env";
import { transportOptions } from "./transport";

/**
 * Service-role client: bypasses RLS. Route handlers and server actions only
 * (guest reads, webhook ingest, agent API — docs/00 §6).
 *
 * Deliberately *not* memoised. A cached service client would outlive the
 * request that created it and could leak state between requests; constructing
 * one is cheap because no network call happens until the first query.
 */
export const createServiceClient = (): SupabaseClient<Database> => {
  if (typeof window !== "undefined") {
    throw new Error("createServiceClient() was called in the browser. The service-role key is server-only.");
  }

  return createSupabaseClient<Database>(supabaseUrl(), supabaseServiceRoleKey(), {
    ...transportOptions(),
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
};
