/**
 * @vitest-environment node
 *
 * The one `api_keys` lookup behind /api/agent/* and /api/webhooks/ingest:
 * it carries `suspended_at` to `verifyApiKey` (so a key "Parar tudo" suspended is refused), and a
 * database without the column still answers.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import type { Database } from "@/lib/db/types";
import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";

import { createApiKeyLookup } from "./api-key-lookup";
import { verifyApiKey } from "./api-keys";

const RAW = generateApiKey();
const HASH = hashApiKey(RAW);

function clientReturning(result: { data: unknown; error: { message: string } | null }) {
  const calls: { table?: string; select?: string; eq?: [string, unknown] } = {};
  const builder = {
    select: (columns: string) => ((calls.select = columns), builder),
    eq: (column: string, value: unknown) => ((calls.eq = [column, value]), builder),
    maybeSingle: vi.fn(async () => result),
  };
  const client = {
    from: (table: string) => ((calls.table = table), builder),
  } as unknown as SupabaseClient<Database>;
  return { client, calls };
}

const ROW = {
  id: "44444444-4444-4444-8444-444444444444",
  name: "hermes:dev",
  scopes: ["ingest", "agent:read"],
  revoked_at: null,
  agent_id: null,
  key_hash: HASH,
  key_prefix: RAW.slice(0, 8),
  mandate_id: null,
  last_used_at: null,
  created_at: "2026-11-01T00:00:00.000Z",
};

describe("createApiKeyLookup", () => {
  it("looks the key up by hash and passes suspended_at on", async () => {
    const { client, calls } = clientReturning({
      data: { ...ROW, suspended_at: "2026-11-10T21:00:00.000Z" },
      error: null,
    });
    const record = await createApiKeyLookup(client)(HASH);
    expect(calls).toEqual({ table: "api_keys", select: "*", eq: ["key_hash", HASH] });
    expect(record).toEqual({
      id: ROW.id,
      name: "hermes:dev",
      scopes: ["ingest", "agent:read"],
      revoked_at: null,
      suspended_at: "2026-11-10T21:00:00.000Z",
      agent_id: null,
    });
  });

  it("a suspended key found by the lookup is refused by verifyApiKey (401)", async () => {
    const { client } = clientReturning({
      data: { ...ROW, suspended_at: "2026-11-10T21:00:00.000Z" },
      error: null,
    });
    await expect(verifyApiKey(`Bearer ${RAW}`, createApiKeyLookup(client))).rejects.toMatchObject({
      status: 401,
      message: "API key suspended (kill switch)",
    });
  });

  it("a database without the column (no migration 080) reads as not suspended", async () => {
    const { client } = clientReturning({ data: ROW, error: null });
    const record = await createApiKeyLookup(client)(HASH);
    expect(record?.suspended_at).toBeNull();
    await expect(verifyApiKey(`Bearer ${RAW}`, createApiKeyLookup(client))).resolves.toMatchObject({
      source: "hermes:dev",
    });
  });

  it("returns only the fields verifyApiKey needs (never the hash)", async () => {
    const { client } = clientReturning({ data: { ...ROW, suspended_at: null }, error: null });
    const record = await createApiKeyLookup(client)(HASH);
    expect(Object.keys(record ?? {}).sort()).toEqual([
      "agent_id",
      "id",
      "name",
      "revoked_at",
      "scopes",
      "suspended_at",
    ]);
  });

  it("returns null for an unknown key and throws on a database error", async () => {
    expect(
      await createApiKeyLookup(clientReturning({ data: null, error: null }).client)(HASH),
    ).toBe(null);
    await expect(
      createApiKeyLookup(clientReturning({ data: null, error: { message: "boom" } }).client)(HASH),
    ).rejects.toThrow("supabase: boom");
  });
});
