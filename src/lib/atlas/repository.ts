/**
 * The database surface `handleMonitor` needs (docs/01 §3).
 *
 * Same shape as `src/lib/ingest/repository.ts`: the service only ever talks to
 * this interface, `supabase-repository.ts` is the only file that knows about
 * PostgREST, and `memory-repository.ts` backs the unit tests.
 */
import type { Enums, TablesInsert } from "@/lib/db/types";

export type AtlasDecisionInsert = TablesInsert<"atlas_decisions">;
export type TaskEventInsert = TablesInsert<"task_events">;

/** `task_events.type` written by the triage pipeline (docs/01 §3). */
export const ATLAS_TRIAGED_EVENT = "atlas.triaged";
export const ATLAS_NOTIFIED_EVENT = "atlas.notified";
/** `task_events.actor` for everything Atlas writes. */
export const ATLAS_ACTOR = "atlas";

/**
 * docs/02 §3: "skip if a `task_events` row `atlas.triaged` exists for this task
 * in the last 6 h".
 */
export const DEDUPE_WINDOW_MS = 6 * 60 * 60 * 1000;

/** What a previous triage of the same task decided, for the dedupe response. */
export interface PreviousTriage {
  verdict: Enums<"atlas_verdict"> | null;
  created_at: string;
}

/** The task plus the one field the prompt and the alert need from `projects`. */
export interface TaskWithProject {
  id: string;
  project_id: string | null;
  project_name: string | null;
}

export interface AtlasRepository {
  /**
   * The most recent `atlas.triaged` event for `taskId` at or after `since`, or
   * `null`. Returning the row (not a boolean) lets the route answer the DB
   * webhook with the verdict it already reached.
   */
  findRecentTriage(taskId: string, since: string): Promise<PreviousTriage | null>;
  insertDecision(row: AtlasDecisionInsert): Promise<{ id: string }>;
  insertEvent(row: TaskEventInsert): Promise<void>;
  /** `null` when the webhook races a delete; the route then skips. */
  getTaskWithProject(taskId: string): Promise<TaskWithProject | null>;
  /**
   * Stamps the dispatch outcome on the decision row: `channel`, `notified_at`
   * (null when nothing was sent) and, on a failed hand-off, the error text in
   * `reasoning` — docs/01 §3 has no dedicated column for it.
   */
  markDelivered(decisionId: string, patch: DecisionDispatchPatch): Promise<void>;
}

/** The columns `markDelivered` writes. */
export interface DecisionDispatchPatch {
  channel: string | null;
  notified_at: string | null;
  reasoning?: string | null;
}
