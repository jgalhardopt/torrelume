/**
 * The database side of /api/mcp (docs/01 §9.14.10).
 *
 * Everything the MCP server knows about a caller or a project comes from these security-definer
 * RPCs (043–046, plus agent_set_phase and append_audit from 042). The route never reads or writes a
 * table itself and never handles a plaintext key past hashing it: the RPCs take the key's sha256.
 * This interface is what the route tests mock; `supabase-rpc.ts` binds it to the service client.
 */
import { z } from "zod";

import type { MandateCapability } from "@/lib/contracts/mandate";
import type { Database, Json } from "@/lib/db/types";

type Functions = Database["public"]["Functions"];

/** The RPCs a tool may call, one per tool. */
export type McpToolRpcName =
  | "agent_project_get"
  | "agent_task_list"
  | "agent_task_create"
  | "agent_task_update"
  | "agent_task_comment"
  | "agent_attach_report"
  | "agent_set_phase"
  | "agent_request_approval";

export type McpToolRpcArgs<N extends McpToolRpcName> = Functions[N]["Args"];

/** What `agent_mcp_session` reports about a key that passed. */
export interface McpSession {
  keyPrefix: string | null;
  mandateId: string;
  agentId: string;
  agentSlug: string;
  role: string | null;
  capabilities: MandateCapability[];
  expiresAt: string;
  projects: { id: string; slug: string; name: string }[];
}

export type McpSessionResult = { ok: true; session: McpSession } | { ok: false; reason: string };

/** The MCP method a session check is for; the audit row's action. */
export type McpSessionAction =
  | "mcp.initialize"
  | "mcp.tools_list"
  | "mcp.tools_call"
  | "mcp.ping"
  | "mcp.notification"
  | "mcp.request";

export interface McpSessionArgs {
  keyHash: string;
  action: McpSessionAction;
  /** initialize and tools/list leave an `allowed` row; everything else only when refused. */
  auditAllowed: boolean;
  tool: string | null;
  requestId: string;
  ip: string | null;
}

/** A refusal the route decides itself (or, for the calendar tools, any audit row) (rate limit, unknown tool or method, invalid input or params, the per-IP failure aggregate), via append_audit. */
export interface McpAuditArgs {
  action: string;
  /**
   * Default `refused`. `allowed` only for the calendar tools, which have no RPC to write
   * their allowed row; `reason` is then ignored.
   */
  outcome?: "allowed" | "refused";
  reason: string;
  requestId: string;
  /** Only a prefix the database verified in this window (agent_mcp_session); never a presented one. */
  keyPrefix: string | null;
  mandateId: string | null;
  agentId: string | null;
  projectId: string | null;
  resource: string | null;
  /** Source address, for the per-IP aggregate of unverified failures. */
  ip: string | null;
  metadata: Record<string, Json>;
}

export interface McpRpc {
  session(args: McpSessionArgs): Promise<McpSessionResult>;
  call<N extends McpToolRpcName>(fn: N, args: McpToolRpcArgs<N>): Promise<unknown>;
  audit(args: McpAuditArgs): Promise<void>;
  /** The amounts this agent was given in the last day, through whichever key (ADR-0032 D5a). */
  shownAmounts(agentId: string): Promise<readonly number[]>;
}

/* -------------------------------------------------------------------------- */
/* Result shapes                                                              */
/* -------------------------------------------------------------------------- */

const sessionRowSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    key_prefix: z.string().nullable(),
    mandate_id: z.string(),
    agent_id: z.string(),
    agent_slug: z.string(),
    role: z.string().nullable(),
    capabilities: z.array(z.string()),
    expires_at: z.string(),
    projects: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string() })),
  }),
  z.object({ ok: z.literal(false), reason: z.string() }),
]);

/** Maps the `agent_mcp_session` jsonb onto `McpSessionResult`; throws on anything else. */
export function toSessionResult(raw: unknown, known: readonly string[]): McpSessionResult {
  const row = sessionRowSchema.parse(raw);
  if (!row.ok) return { ok: false, reason: row.reason };
  return {
    ok: true,
    session: {
      keyPrefix: row.key_prefix,
      mandateId: row.mandate_id,
      agentId: row.agent_id,
      agentSlug: row.agent_slug,
      role: row.role,
      // Only catalogue values: a capability this build does not know grants no tool.
      capabilities: row.capabilities.filter((c): c is MandateCapability => known.includes(c)),
      expiresAt: row.expires_at,
      projects: row.projects,
    },
  };
}

/** Every agent_* RPC answers `{ok: true, …}` or `{ok: false, reason}`. */
export const toolRpcResultSchema = z.union([
  z.looseObject({ ok: z.literal(true) }),
  z.object({
    ok: z.literal(false),
    reason: z.string().min(1).max(64),
    /** Only the calendar tools send these (the service's time rules); the RPCs never do. */
    issues: z
      .array(z.object({ path: z.string().max(200), message: z.string().max(500) }))
      .max(20)
      .optional(),
  }),
]);
export type ToolRpcResult = z.infer<typeof toolRpcResultSchema>;
