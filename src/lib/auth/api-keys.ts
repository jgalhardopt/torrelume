/**
 * Machine authentication — docs/02 §1.2 and §1.3.
 *
 * `Authorization: Bearer gsk_<32 base64url chars>`. The route hashes the key,
 * looks it up in `api_keys`, rejects revoked and suspended keys and checks
 * scopes. The database lookup is injected so this module stays free of
 * Supabase.
 *
 * Suspended: "Parar tudo" (`kill_switch`, migration
 * 080) sets `suspended_at` on every live global key — the Hermes profiles,
 * Atlas, ingest — and `global_keys_resume` clears it. A suspended key is
 * refused exactly like a revoked one (401), until the owner resumes it.
 */
import { agentScopeSchema, type AgentScope } from "@/lib/contracts/common";
import { constantTimeEqual, hashApiKey } from "@/lib/crypto/hash";
import { isApiKeyFormat, parseBearerToken } from "@/lib/crypto/tokens";

import { ApiError } from "./errors";

/** The `api_keys` columns this module needs. */
export interface ApiKeyRecord {
  id: string;
  name: string;
  scopes: string[];
  revoked_at: string | null;
  /** Set by the kill switch, cleared by `global_keys_resume`. */
  suspended_at: string | null;
  agent_id: string | null;
}

export interface VerifiedApiKey {
  id: string;
  /** `api_keys.name` — written to `task_events.actor` and `tasks.source`. */
  source: string;
  scopes: AgentScope[];
  agentId: string | null;
  keyHash: string;
}

export type ApiKeyLookup = (keyHash: string) => Promise<ApiKeyRecord | null> | ApiKeyRecord | null;

function knownScopes(scopes: string[]): AgentScope[] {
  return scopes.filter((scope): scope is AgentScope => agentScopeSchema.safeParse(scope).success);
}

/**
 * Verifies an `Authorization` header against `api_keys`.
 * Throws `ApiError` 401 for a missing, malformed, unknown, revoked or suspended key.
 */
export async function verifyApiKey(
  authorizationHeader: string | null | undefined,
  lookup: ApiKeyLookup,
): Promise<VerifiedApiKey> {
  const rawKey = parseBearerToken(authorizationHeader);
  if (!rawKey || !isApiKeyFormat(rawKey)) {
    throw ApiError.unauthorized("Missing or malformed API key");
  }

  const keyHash = hashApiKey(rawKey);
  const record = await lookup(keyHash);
  if (!record) {
    throw ApiError.unauthorized("Unknown API key");
  }
  if (record.revoked_at !== null) {
    throw ApiError.unauthorized("API key revoked");
  }
  if (record.suspended_at !== null) {
    throw ApiError.unauthorized("API key suspended (kill switch)");
  }

  return {
    id: record.id,
    source: record.name,
    scopes: knownScopes(record.scopes),
    agentId: record.agent_id,
    keyHash,
  };
}

export function hasScope(key: VerifiedApiKey, scope: AgentScope): boolean {
  return key.scopes.includes(scope);
}

/** Throws `ApiError` 403 when the key lacks the scope. */
export function requireScope(key: VerifiedApiKey, scope: AgentScope): VerifiedApiKey {
  if (!hasScope(key, scope)) {
    throw ApiError.forbidden(`Scope '${scope}' required`, {
      required: scope,
      granted: key.scopes,
    });
  }
  return key;
}

/** Header carrying the Supabase Database Webhook secret (docs/02 §1.3). */
export const SUPABASE_WEBHOOK_HEADER = "X-Torrelume-Secret";

/**
 * Constant-time check of the Database Webhook secret.
 * Throws `ApiError` 401 when the header is missing or does not match.
 */
export function requireWebhookSecret(
  headerValue: string | null | undefined,
  expected: string | undefined,
): void {
  if (!expected) {
    throw ApiError.internal("SUPABASE_WEBHOOK_SECRET is not configured");
  }
  if (!headerValue || !constantTimeEqual(headerValue, expected)) {
    throw ApiError.unauthorized("Invalid webhook secret");
  }
}
