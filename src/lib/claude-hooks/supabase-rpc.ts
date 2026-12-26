import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/db/types";

import type { ClaudeHooksRpc } from "./rpc";

/**
 * `ClaudeHooksRpc` over the service-role client. Same client and the same error rule as
 * /api/mcp (src/lib/mcp/supabase-rpc.ts): a failure is reduced to its code, because a PostgREST
 * error text could quote an argument and the key hash is one. Absent values are left out rather
 * than sent as null, so the functions' defaults apply.
 */
export function createSupabaseClaudeHooksRpc(client: SupabaseClient<Database>): ClaudeHooksRpc {
  return {
    async sessionEvent(args) {
      const { data, error } = await client.rpc("agent_session_event", {
        p_key_hash: args.keyHash,
        p_event: args.event,
        p_session_id: args.sessionId,
        p_stop_hook_active: args.stopHookActive,
        p_request_id: args.requestId,
        ...(args.projectId === null ? {} : { p_project_id: args.projectId }),
        ...(args.taskId === null ? {} : { p_task_id: args.taskId }),
        ...(args.cwdName === null ? {} : { p_cwd_name: args.cwdName }),
        ...(args.source === null ? {} : { p_source: args.source }),
        ...(args.model === null ? {} : { p_model: args.model }),
        ...(args.endReason === null ? {} : { p_end_reason: args.endReason }),
        ...(args.todoKind === null ? {} : { p_todo_kind: args.todoKind }),
        ...(args.ip === null ? {} : { p_ip: args.ip }),
      });
      if (error) throw rpcFailure("agent_session_event", error.code);
      return data;
    },

    async subscriptionSample(args) {
      const { data, error } = await client.rpc("agent_record_subscription_sample", {
        p_key_hash: args.keyHash,
        p_observed_at: args.observedAt,
        p_request_id: args.requestId,
        ...(args.fiveHourPct === null ? {} : { p_five_hour_pct: args.fiveHourPct }),
        ...(args.sevenDayPct === null ? {} : { p_seven_day_pct: args.sevenDayPct }),
        ...(args.fiveHourResetsAt === null ? {} : { p_five_hour_resets_at: args.fiveHourResetsAt }),
        ...(args.sevenDayResetsAt === null ? {} : { p_seven_day_resets_at: args.sevenDayResetsAt }),
        ...(args.ip === null ? {} : { p_ip: args.ip }),
      });
      if (error) throw rpcFailure("agent_record_subscription_sample", error.code);
      return data;
    },

    async audit(args) {
      const { error } = await client.rpc("append_audit", {
        p_actor_kind: "agent",
        p_action: args.action,
        p_outcome: "refused",
        p_reason: args.reason,
        p_request_id: args.requestId,
        p_metadata: args.metadata,
        ...(args.keyPrefix === null ? {} : { p_actor_key_prefix: args.keyPrefix }),
        ...(args.mandateId === null ? {} : { p_actor_mandate_id: args.mandateId }),
        ...(args.agentId === null ? {} : { p_actor_agent_id: args.agentId }),
        ...(args.resource === null ? {} : { p_resource: args.resource }),
        ...(args.ip === null ? {} : { p_ip: args.ip }),
      });
      if (error) throw rpcFailure("append_audit", error.code);
    },
  };
}

function rpcFailure(fn: string, code: string | undefined): Error {
  return new Error(`supabase rpc ${fn} failed (${code ?? "no code"})`);
}
