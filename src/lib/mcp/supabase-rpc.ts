import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { mandateCapabilitySchema } from "@/lib/contracts/mandate";
import type { Database } from "@/lib/db/types";

import { toSessionResult, type McpRpc, type McpToolRpcArgs, type McpToolRpcName } from "./rpc";

/**
 * `McpRpc` over the service-role client. The client is the one the Agent API already
 * uses (server-only, docs/00 §6); the agent never sees it. Errors are reduced to a code-only
 * message: a PostgREST error text could quote an argument, and the key hash is one.
 */
export function createSupabaseMcpRpc(client: SupabaseClient<Database>): McpRpc {
  const known = mandateCapabilitySchema.options;

  return {
    async session(args) {
      const { data, error } = await client.rpc("agent_mcp_session", {
        p_key_hash: args.keyHash,
        p_action: args.action,
        p_audit_allowed: args.auditAllowed,
        ...(args.tool === null ? {} : { p_tool: args.tool }),
        p_request_id: args.requestId,
        ...(args.ip === null ? {} : { p_ip: args.ip }),
      });
      if (error) throw rpcFailure("agent_mcp_session", error.code);
      return toSessionResult(data, known);
    },

    async call<N extends McpToolRpcName>(fn: N, args: McpToolRpcArgs<N>) {
      // supabase-js types `rpc` per function name; a generic name widens it past what it can infer.
      const rpc = client.rpc.bind(client) as (
        name: string,
        params: object,
      ) => PromiseLike<{ data: unknown; error: { code?: string } | null }>;
      const { data, error } = await rpc(fn, args);
      if (error) throw rpcFailure(fn, error.code);
      return data;
    },

    async audit(args) {
      const { error } = await client.rpc("append_audit", {
        p_actor_kind: "agent",
        p_action: args.action,
        p_outcome: args.outcome ?? "refused",
        // audit_log keeps a reason for refusals only (agent_audit does the same).
        ...(args.outcome === "allowed" ? {} : { p_reason: args.reason }),
        p_request_id: args.requestId,
        p_metadata: args.metadata,
        ...(args.keyPrefix === null ? {} : { p_actor_key_prefix: args.keyPrefix }),
        ...(args.mandateId === null ? {} : { p_actor_mandate_id: args.mandateId }),
        ...(args.agentId === null ? {} : { p_actor_agent_id: args.agentId }),
        ...(args.projectId === null ? {} : { p_project_id: args.projectId }),
        ...(args.resource === null ? {} : { p_resource: args.resource }),
        ...(args.ip === null ? {} : { p_ip: args.ip }),
      });
      if (error) throw rpcFailure("append_audit", error.code);
    },

    async shownAmounts(agentId) {
      const { data, error } = await client.rpc("agent_money_recent", { p_agent_id: agentId });
      if (error || data === null) throw rpcFailure("agent_money_recent", error?.code);
      return data.map(Number);
    },
  };
}

function rpcFailure(fn: string, code: string | undefined): Error {
  return new Error(`supabase rpc ${fn} failed (${code ?? "no code"})`);
}
