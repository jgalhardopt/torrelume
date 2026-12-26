"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../db/types";
import { browserTransportOptions } from "../demo/browser";
import { supabasePublishableKey, supabaseUrl } from "./env";

let browserClient: SupabaseClient<Database> | undefined;

/**
 * Browser Supabase client (publishable key + RLS).
 *
 * `createBrowserClient` is already a singleton per set of arguments, but we keep
 * our own reference so React re-renders never pay for the argument check.
 */
export const createClient = (): SupabaseClient<Database> => {
  if (browserClient === undefined) {
    const client = createBrowserClient<Database>(
      supabaseUrl(),
      supabasePublishableKey(),
      browserTransportOptions(),
    );
    // The session arrives from the cookie as INITIAL_SESSION, and supabase-js only forwards
    // SIGNED_IN / TOKEN_REFRESHED to the Realtime socket. Without this the socket joins with
    // the publishable key, RLS denies every row and postgres_changes frames come back as
    // `errors: ["Error 401: Unauthorized"]` with an empty record.
    // `setAuth` also re-authorises channels that already joined.
    client.auth.onAuthStateChange((_event, session) => {
      const token = session?.access_token;
      if (token) void client.realtime.setAuth(token);
    });
    browserClient = client;
  }
  return browserClient;
};
