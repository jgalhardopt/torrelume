import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/db/types";

import type { ApiKeyLookup, ApiKeyRecord } from "./api-keys";

/**
 * The `api_keys` lookup by hash that `verifyApiKey` needs (docs/02 §1.2), one copy for
 * /api/agent/* (`src/lib/agent-api/deps.ts`) and /api/webhooks/ingest (`src/lib/ingest/deps.ts`),
 * over the service-role client they already hold.
 *
 * `select("*")` rather than a column list, on purpose: `suspended_at` (migration 080)
 * is read wherever it exists, and a database without it (those migrations are missing, so there is no
 * kill switch and nothing that could be suspended) keeps answering instead of failing every request
 * on an unknown column. Only the fields below leave this function.
 */
export function createApiKeyLookup(client: SupabaseClient<Database>): ApiKeyLookup {
  return async (keyHash: string): Promise<ApiKeyRecord | null> => {
    const { data, error } = await client
      .from("api_keys")
      .select("*")
      .eq("key_hash", keyHash)
      .maybeSingle();
    if (error) throw new Error(`supabase: ${error.message}`);
    if (data === null) return null;
    const row = data as Partial<ApiKeyRecord> & Pick<ApiKeyRecord, "id" | "name" | "scopes">;
    return {
      id: row.id,
      name: row.name,
      scopes: row.scopes,
      revoked_at: row.revoked_at ?? null,
      suspended_at: row.suspended_at ?? null,
      agent_id: row.agent_id ?? null,
    };
  };
}
