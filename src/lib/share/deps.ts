import "server-only";

import { createServiceClient } from "@/lib/supabase/service";

import { createSupabaseShareRepository } from "./supabase-repository";
import { shareLimiter, type ShareDeps } from "./service";

/**
 * Production wiring for the guest share handlers.
 *
 * A service-role client (RLS bypassed, scope enforced in TypeScript — docs/01 §5)
 * because guests have no Supabase session at all, the peppered-hash secret, and
 * the process-wide rate limiter. Read lazily: `next build` compiles this file
 * without real secrets, so nothing may throw at import time.
 */
export function createShareDeps(): ShareDeps {
  return {
    repo: createSupabaseShareRepository(createServiceClient()),
    pepper: process.env.SHARE_TOKEN_PEPPER,
    now: () => new Date(),
    limiter: shareLimiter,
  };
}
