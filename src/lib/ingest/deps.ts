import "server-only";

import { createServiceClient } from "@/lib/supabase/service";
import { createApiKeyLookup } from "@/lib/auth/api-key-lookup";
import { keyThrottle } from "@/lib/auth/key-throttle";
import { createSupabaseMoneyStore } from "@/lib/agent-api/money-supabase-store";

import type { IngestDeps } from "./service";
import { createSupabaseIngestRepository } from "./supabase-repository";

/**
 * The production wiring for `handleIngest`: a service-role client (RLS bypassed,
 * scope enforced in TypeScript — docs/01 §5) plus the `api_keys` lookup by hash
 * that `verifyApiKey` needs (docs/02 §1.2; revoked and suspended keys are refused:
 * `src/lib/auth/api-key-lookup.ts`).
 */
export function createIngestDeps(): IngestDeps {
  const client = createServiceClient();

  return {
    repo: createSupabaseIngestRepository(client),
    now: () => new Date(),
    lookupApiKey: createApiKeyLookup(client),
    throttle: keyThrottle,
    money: createSupabaseMoneyStore(client),
  };
}
