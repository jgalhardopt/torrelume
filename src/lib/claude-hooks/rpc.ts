/**
 * The database side of /api/hooks/claude-code (docs/01 §9.14.12).
 *
 * Two security-definer RPCs (061) do everything: they check the key's mandate from its sha256,
 * write the row, audit the call (allowed or refused) and answer `{ok, …}` or
 * `{ok: false, reason, stage}`. The route never reads or writes a table and never handles the
 * plaintext key past hashing it. `append_audit` (042) carries the refusals the route decides itself
 * (rate limits, the per-IP aggregate of unverified keys). This interface is what the tests mock;
 * `supabase-rpc.ts` binds it to the service client.
 */
import { z } from "zod";

import type { Json } from "@/lib/db/types";

export interface HookIdentity {
  /** `api_keys.key_prefix` as the database returned it for a verified key (never a presented one). */
  keyPrefix: string | null;
  mandateId: string;
  agentId: string;
  agentSlug: string;
}

export interface SessionEventArgs {
  keyHash: string;
  event: "session_start" | "session_end" | "stop" | "task_event";
  sessionId: string;
  projectId: string | null;
  taskId: string | null;
  cwdName: string | null;
  source: string | null;
  model: string | null;
  endReason: string | null;
  todoKind: "created" | "completed" | null;
  stopHookActive: boolean;
  requestId: string;
  ip: string | null;
}

export interface SubscriptionSampleArgs {
  keyHash: string;
  fiveHourPct: number | null;
  sevenDayPct: number | null;
  /** ISO-8601. */
  fiveHourResetsAt: string | null;
  sevenDayResetsAt: string | null;
  observedAt: string;
  requestId: string;
  ip: string | null;
}

/** A refusal the route decides itself, written through append_audit as actor `agent`. */
export interface HookAuditArgs {
  action: string;
  reason: string;
  requestId: string;
  /** Only a prefix the database verified in this window; never one a caller presented. */
  keyPrefix: string | null;
  mandateId: string | null;
  agentId: string | null;
  resource: string | null;
  ip: string | null;
  metadata: Record<string, Json>;
}

export interface ClaudeHooksRpc {
  /** agent_session_event → raw jsonb (parsed by `toHookResult`). */
  sessionEvent(args: SessionEventArgs): Promise<unknown>;
  /** agent_record_subscription_sample → raw jsonb. */
  subscriptionSample(args: SubscriptionSampleArgs): Promise<unknown>;
  audit(args: HookAuditArgs): Promise<void>;
}

/* -------------------------------------------------------------------------- */
/* Result shapes                                                              */
/* -------------------------------------------------------------------------- */

const reasonSchema = z.string().min(1).max(64);
const identityShape = {
  key_prefix: z.string().nullable(),
  mandate_id: z.string(),
  agent_id: z.string(),
  agent_slug: z.string(),
};

const rawResultSchema = z.union([
  z.looseObject({ ok: z.literal(true), ...identityShape }),
  z.object({ ok: z.literal(false), stage: z.literal("key"), reason: reasonSchema }),
  z.looseObject({
    ok: z.literal(false),
    stage: z.literal("event"),
    reason: reasonSchema,
    ...identityShape,
  }),
]);

export type HookRpcResult =
  | { ok: true; identity: HookIdentity; data: Record<string, unknown> }
  | { ok: false; stage: "key"; reason: string }
  | { ok: false; stage: "event"; reason: string; identity: HookIdentity };

/** Maps either RPC's jsonb onto `HookRpcResult`; throws on anything else. */
export function toHookResult(raw: unknown): HookRpcResult {
  const row = rawResultSchema.parse(raw);
  if (row.ok === false && row.stage === "key") {
    return { ok: false, stage: "key", reason: row.reason };
  }
  const { key_prefix, mandate_id, agent_id, agent_slug, ...rest } = row as typeof row & {
    key_prefix: string | null;
    mandate_id: string;
    agent_id: string;
    agent_slug: string;
  };
  const identity: HookIdentity = {
    keyPrefix: key_prefix,
    mandateId: mandate_id,
    agentId: agent_id,
    agentSlug: agent_slug,
  };
  if (row.ok === false) return { ok: false, stage: "event", reason: row.reason, identity };
  return { ok: true, identity, data: rest };
}
