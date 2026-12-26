/**
 * The reads behind Analytics, with failure kept apart from emptiness.
 *
 * The page used to take `.data ?? []` from four reads and never look at `.error`, so a failed
 * read drew zeros and "No assigned tasks yet" (rule 10: a failed read is never an empty
 * list). Any read that errors now makes the whole result `{ ok: false }`: a roll-up built from
 * three of four reads would be a wrong number, which is worse than none.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { readAll } from "@/lib/db/read-all";
import type { Database } from "@/lib/db/types";

import { computeAnalytics, type AnalyticsReport } from "./compute";

export type AnalyticsResult =
  { readonly ok: true; readonly report: AnalyticsReport } | { readonly ok: false };

export async function loadAnalytics(
  supabase: SupabaseClient<Database>,
  windowDays: number,
  now: number = Date.now(),
): Promise<AnalyticsResult> {
  const since = new Date(now - windowDays * 24 * 60 * 60 * 1000).toISOString();

  const [tasks, agents, approvals, decisions] = await Promise.all([
    // Read whole, page by page: these grow for ever and one read stops at 1000 rows.
    readAll(() =>
      supabase
        .from("tasks")
        .select(
          "id, assignee_id, status, created_at, completed_at, archived_at, deleted_at, is_ai_blocker",
        ),
    ),
    supabase.from("agents").select("id, name, kind"),
    // Every pending approval (all time, pending is pending) plus the decisions made
    // inside the window; the decided rows used to grow without bound and dominated the read.
    readAll(() =>
      supabase
        .from("approvals")
        .select("id, decision, decided_at")
        .or(`decision.eq.pending,decided_at.gte.${since}`),
    ),
    readAll(() =>
      supabase.from("atlas_decisions").select("id, verdict, created_at").gte("created_at", since),
    ),
  ]);

  if (
    tasks.error !== null ||
    agents.error !== null ||
    approvals.error !== null ||
    decisions.error !== null
  ) {
    return { ok: false };
  }

  return {
    ok: true,
    report: computeAnalytics(tasks.data, agents.data ?? [], approvals.data, decisions.data),
  };
}
