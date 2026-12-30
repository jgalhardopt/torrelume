/**
 * The database surface the Agent API needs (docs/02 §4).
 *
 * Same shape as `src/lib/ingest/repository.ts`: every read and write the agent
 * routes perform goes through this interface, so `service.ts` stays free of
 * Supabase and the unit tests run against `createMemoryAgentRepository()`.
 * `supabase-repository.ts` is the only file here that knows about PostgREST.
 */
import { langTag } from "@/i18n/config";
import type { Enums, Json, Tables, TablesInsert, TablesUpdate } from "@/lib/db/types";

export type AgentTaskRow = Tables<"tasks">;
export type TaskUpdate = TablesUpdate<"tasks">;
export type TaskEventRow = Tables<"task_events">;
export type TaskEventInsert = TablesInsert<"task_events">;
export type ApprovalRow = Tables<"approvals">;
export type ProjectNoteInsert = TablesInsert<"project_notes">;

/**
 * ADR-0014 — everything an atomic approval decision needs. The RPC (or the in-memory
 * mirror) decides the row, unblocks the task and writes the audit event in one transaction.
 */
export interface ApprovalDecisionInput {
  readonly approvalId: string;
  readonly decision: "approved" | "rejected" | "answered";
  readonly answerMd: string | null;
  readonly decidedVia: "web" | "telegram" | "atlas" | "api";
  readonly decidedAt: string;
  readonly actor: string;
  /** `task_events.payload` without `approval_id` — the repository/RPC injects it. */
  readonly payload: Json;
}

export interface ApprovalDecision {
  readonly taskId: string;
  readonly approvalId: string;
  readonly decision: "approved" | "rejected" | "answered";
}

/**
 * `agents` columns the Agent API reads. `name` and `hermes_profile` are there for
 * the delegate route: the Hermes payload is addressed to the profile and
 * the failure note names the agent, exactly as the UI action does.
 */
export interface AgentRef {
  id: string;
  slug: string;
  kind: Enums<"agent_kind">;
  name: string;
  hermes_profile: string | null;
  created_at: string;
}

/**
 * `projects` columns the Agent API reads: `context_md`/`goals_md` for task detail,
 * `summary`/`status` for `GET /api/agent/projects` and `archived_at` so a write
 * aimed at an archived project can be refused.
 */
export interface ProjectRow {
  id: string;
  slug: string;
  name: string;
  summary: string | null;
  context_md: string;
  goals_md: string;
  status: string;
  archived_at: string | null;
}

/** A project row plus the two counts `GET /api/agent/projects` carries. */
export interface ProjectWithCounts extends ProjectRow {
  pending_count: number;
  hitl_count: number;
}

/** One project's open-task counts, as `project_stats` gives them. */
export interface ProjectCounts {
  project_id: string;
  pending_count: number;
  hitl_count: number;
}

/** A project is out of Atlas's reach once it is archived (docs/01 §9.4). */
export function isArchived(project: Pick<ProjectRow, "status" | "archived_at">): boolean {
  return project.archived_at !== null || project.status === "archived";
}

/**
 * Puts the counts on their projects and sorts by name: shared by both `AgentRepository`
 * implementations so the in-memory one cannot drift from the SQL one. The instance language's
 * collation, so "Álvaro" sorts where its reader expects it.
 */
export function withProjectCounts(
  projects: readonly ProjectRow[],
  counts: readonly ProjectCounts[],
): ProjectWithCounts[] {
  const byProject = new Map(counts.map((count) => [count.project_id, count]));
  return projects
    .map((project) => {
      const count = byProject.get(project.id);
      return {
        ...project,
        pending_count: count?.pending_count ?? 0,
        hitl_count: count?.hitl_count ?? 0,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, langTag()));
}

/** An `atlas_decisions` row that waits for the briefing: a `notify`, or an alert held back. */
export interface AtlasNotification {
  id: string;
  task_id: string;
  verdict: Enums<"atlas_verdict">;
  summary: string;
  action: string | null;
  created_at: string;
  /** The task it is about, for whose words are in it. */
  task: { edited_by: string | null } | null;
}

export interface TaskFilter {
  status?: Enums<"task_status"> | undefined;
  projectId?: string | undefined;
  assigneeId?: string | undefined;
  /** `assigneeId` is the owner's row: their `admin` tasks count too (`src/lib/agents/owner.ts`). */
  assigneeIsOwner?: boolean | undefined;
  hitl?: boolean | undefined;
  limit: number;
}

/** A task in one of these statuses is no longer "pending" (docs/01 §4). */
export const CLOSED_STATUSES = [
  "done",
  "cancelled",
] as const satisfies readonly Enums<"task_status">[];

/** `atlas_decisions.channel` written when a `notify` decision is read out in a briefing (docs/01 §3). */
export const BRIEFING_CHANNEL = "briefing";

/** Upper bound on the rows the briefing pulls, so one runaway project cannot blow the response up. */
export const BRIEFING_TASK_LIMIT = 500;

/** docs/02 §4: task detail carries the last 20 events. */
export const TASK_EVENT_LIMIT = 20;

export interface AgentRepository {
  /** `api_keys.last_used_at` bump (docs/02 §1.2). Best effort — never fatal. */
  touchApiKey(id: string, at: string): Promise<void>;

  /* reads */
  listAgents(): Promise<AgentRef[]>;
  listProjects(): Promise<ProjectRow[]>;
  /** Every non-archived project with its pending/HITL counts, sorted by name (docs/02 §4 addendum). */
  listProjectsWithCounts(): Promise<ProjectWithCounts[]>;
  /** `ref` is a project slug or uuid (docs/02 §4 query string). */
  findProject(ref: string): Promise<ProjectRow | null>;
  findAgentBySlug(slug: string): Promise<AgentRef | null>;
  /** Like every list here: no deleted or archived task, and none of an archived project. */
  listTasks(filter: TaskFilter): Promise<AgentTaskRow[]>;
  /** The most urgent open tasks: the briefing's working set. */
  listOpenTasks(limit: number): Promise<AgentTaskRow[]>;
  /** Open tasks with a deadline before `before`, soonest first, whatever their priority. */
  listTasksDueBefore(before: string, limit: number): Promise<AgentTaskRow[]>;
  findTaskById(id: string): Promise<AgentTaskRow | null>;
  findTasksByIds(ids: readonly string[]): Promise<AgentTaskRow[]>;
  /** Live tasks other than `exceptTaskId` that carry this worker card id. */
  findTasksByExternalRef(externalRef: string, exceptTaskId: string): Promise<AgentTaskRow[]>;
  listSubtasks(parentTaskId: string): Promise<AgentTaskRow[]>;
  /** Newest first, capped at `limit`. */
  listEvents(taskId: string, limit: number): Promise<TaskEventRow[]>;
  listPendingApprovalsForTask(taskId: string): Promise<ApprovalRow[]>;
  /** Every `decision = 'pending'` approval, oldest first. */
  listPendingApprovals(): Promise<ApprovalRow[]>;
  findApproval(id: string): Promise<ApprovalRow | null>;
  /**
   * ADR-0026 D2 — is this id a `mail_grants` row? The approve route refuses one: a mail
   * window is decided by the owner in torrelume only, never through the Agent API.
   */
  isMailGrant(id: string): Promise<boolean>;
  /** Undelivered `atlas_decisions`: verdict `notify`, or any verdict left to the briefing. */
  listUndeliveredNotifications(): Promise<AtlasNotification[]>;

  /* writes */
  updateTask(id: string, patch: TaskUpdate): Promise<AgentTaskRow>;
  /**
   * ADR-0014 — the atomic decision: approve row + unblock task + audit event in one
   * transaction, with `decision = 'pending'` as the compare-and-set. `null` means somebody else
   * decided it first (or it does not exist), which the service answers with 409.
   */
  decideApproval(input: ApprovalDecisionInput): Promise<ApprovalDecision | null>;
  /** Returns the new `task_events.id` — the comment route echoes it (docs/02 §4). */
  insertEvent(row: TaskEventInsert): Promise<{ id: number }>;
  /** Returns the new `project_notes.id` — the note route echoes it (docs/02 §4 addendum). */
  insertProjectNote(row: ProjectNoteInsert): Promise<{ id: string }>;
  markNotificationsDelivered(ids: readonly string[], at: string, channel: string): Promise<void>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Decides whether a `project` reference is a uuid or a slug (docs/02 §2 and §4). */
export function looksLikeUuid(value: string): boolean {
  return UUID_RE.test(value);
}
