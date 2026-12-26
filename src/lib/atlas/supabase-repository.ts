/**
 * The PostgREST implementation of `AtlasRepository`.
 *
 * The service-role client is passed in (RLS bypassed — docs/01 §5) so this
 * module never reads environment variables and stays importable from a test
 * that supplies a stub client.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database, Enums } from "@/lib/db/types";

import {
  ATLAS_TRIAGED_EVENT,
  type AtlasDecisionInsert,
  type AtlasRepository,
  type PreviousTriage,
  type TaskEventInsert,
  type TaskWithProject,
} from "./repository";

function unwrap<T>(result: { data: T; error: { message: string; code?: string } | null }): T {
  if (result.error) {
    const error = new Error(`supabase: ${result.error.message}`) as Error & { code?: string };
    if (result.error.code !== undefined) error.code = result.error.code;
    throw error;
  }
  return result.data;
}

function unwrapRow<T>(
  result: { data: T | null; error: { message: string; code?: string } | null },
  what: string,
): T {
  const data = unwrap(result);
  if (data === null) throw new Error(`supabase: ${what} returned no row`);
  return data;
}

function unwrapRows<T>(result: {
  data: T[] | null;
  error: { message: string; code?: string } | null;
}): T[] {
  return unwrap(result) ?? [];
}

/** `task_events.payload` is free-form jsonb; read the verdict defensively. */
function readVerdict(payload: unknown): Enums<"atlas_verdict"> | null {
  if (typeof payload !== "object" || payload === null) return null;
  const value = (payload as { verdict?: unknown }).verdict;
  return value === "critical" || value === "notify" || value === "ignore" ? value : null;
}

export function createSupabaseAtlasRepository(client: SupabaseClient<Database>): AtlasRepository {
  const repo: AtlasRepository = {
    async findRecentTriage(taskId, since): Promise<PreviousTriage | null> {
      const rows = unwrapRows(
        await client
          .from("task_events")
          .select("payload, created_at")
          .eq("task_id", taskId)
          .eq("type", ATLAS_TRIAGED_EVENT)
          .gte("created_at", since)
          .order("created_at", { ascending: false })
          .limit(1),
      );
      const row = rows[0];
      if (!row) return null;
      return { verdict: readVerdict(row.payload), created_at: row.created_at };
    },

    async insertDecision(row: AtlasDecisionInsert) {
      return unwrapRow(
        await client.from("atlas_decisions").insert(row).select("id").single(),
        "atlas_decisions.insert",
      );
    },

    async insertEvent(row: TaskEventInsert) {
      unwrap(await client.from("task_events").insert(row));
    },

    async getTaskWithProject(taskId): Promise<TaskWithProject | null> {
      const row = unwrap(
        await client
          .from("tasks")
          .select("id, project_id, projects(name)")
          .eq("id", taskId)
          .is("deleted_at", null)
          .maybeSingle(),
      );
      if (!row) return null;
      // PostgREST embeds a to-one relation as an object (or null).
      const project = row.projects as { name: string } | null;
      return {
        id: row.id,
        project_id: row.project_id,
        project_name: project?.name ?? null,
      };
    },

    async markDelivered(decisionId, patch) {
      unwrap(
        await client
          .from("atlas_decisions")
          .update({
            notified_at: patch.notified_at,
            channel: patch.channel,
            ...(patch.reasoning === undefined ? {} : { reasoning: patch.reasoning }),
          })
          .eq("id", decisionId),
      );
    },
  };

  return repo;
}
