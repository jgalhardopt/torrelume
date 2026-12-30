/**
 * The PostgREST implementation of `AgentRepository`.
 *
 * The client is passed in (service-role, RLS bypassed — docs/01 §5) so this
 * module never reaches for environment variables and stays importable from a
 * test that supplies a stub client.
 *
 * Ordering is done in SQL *before* the limit (`is_ai_blocker` desc, `priority`
 * asc — the enum is declared urgent→low so ascending is most-urgent-first — then
 * `deadline_at` asc). `service.ts` re-sorts the page with
 * `sortByAbsoluteUrgency` to pin down the exact tie-breaks, but the database has
 * to agree on the ordering or a `limit` could drop the very tasks the caller
 * wanted.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/db/types";

import {
  CLOSED_STATUSES,
  looksLikeUuid,
  withProjectCounts,
  type AgentRef,
  type AgentRepository,
  type AgentTaskRow,
  type ApprovalDecision,
  type ApprovalRow,
  type AtlasNotification,
  type ProjectNoteInsert,
  type ProjectRow,
  type ProjectWithCounts,
  type TaskEventInsert,
  type TaskEventRow,
  type TaskFilter,
  type TaskUpdate,
} from "./repository";

const PROJECT_COLUMNS = "id, slug, name, summary, context_md, goals_md, status, archived_at";
const AGENT_COLUMNS = "id, slug, kind, name, hermes_profile, created_at";
const NOTIFICATION_COLUMNS =
  "id, task_id, verdict, summary, action, created_at, task:tasks(edited_by)";

/** Postgrest `in` list literal: `("done","cancelled")`. */
const inList = (values: readonly string[]): string => `(${values.join(",")})`;

/** Supabase returns `{ data, error }`; anything in `error` is thrown so the route can log it. */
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

type Client = SupabaseClient<Database>;

/**
 * `tasks` ordered the way docs/02 §4 asks for: HITL > priority > deadline. Only what is still on the
 * board: no deleted or archived task, and none whose project is archived. The project comes along
 * as an embedded id, filtered to live projects; an inbox task has none.
 */
function liveTasks(client: Client) {
  return client
    .from("tasks")
    .select("*, projects(id)")
    .is("deleted_at", null)
    .is("archived_at", null)
    .is("projects.archived_at", null)
    .neq("projects.status", "archived")
    .or("project_id.is.null,projects.not.is.null");
}

const byUrgency = (query: ReturnType<typeof liveTasks>) =>
  query
    .order("is_ai_blocker", { ascending: false })
    .order("priority", { ascending: true })
    .order("deadline_at", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: true });

/** The row without the embedded project. */
const taskRows = (rows: readonly (AgentTaskRow & { projects: unknown })[]): AgentTaskRow[] =>
  rows.map(({ projects: _projects, ...task }) => task);

export function createSupabaseAgentRepository(client: Client): AgentRepository {
  return {
    async touchApiKey(id, at) {
      unwrap(await client.from("api_keys").update({ last_used_at: at }).eq("id", id));
    },

    async listAgents(): Promise<AgentRef[]> {
      return unwrapRows(await client.from("agents").select(AGENT_COLUMNS));
    },

    async listProjects(): Promise<ProjectRow[]> {
      return unwrapRows(
        await client
          .from("projects")
          .select(PROJECT_COLUMNS)
          .is("archived_at", null)
          .neq("status", "archived")
          .order("created_at", { ascending: true }),
      );
    },

    /** The counts come from SQL, so they are right past PostgREST's 1000 rows. */
    async listProjectsWithCounts(): Promise<ProjectWithCounts[]> {
      const [projects, counts] = await Promise.all([
        client
          .from("projects")
          .select(PROJECT_COLUMNS)
          .is("archived_at", null)
          .neq("status", "archived"),
        client.from("project_stats").select("project_id, pending_count, hitl_count"),
      ]);

      return withProjectCounts(
        unwrapRows(projects),
        // A view's columns are nullable in the generated types; these three never are.
        unwrapRows(counts).map((row) => ({
          project_id: row.project_id ?? "",
          pending_count: row.pending_count ?? 0,
          hitl_count: row.hitl_count ?? 0,
        })),
      );
    },

    async findProject(ref): Promise<ProjectRow | null> {
      const column = looksLikeUuid(ref) ? "id" : "slug";
      return unwrap(
        await client.from("projects").select(PROJECT_COLUMNS).eq(column, ref).maybeSingle(),
      );
    },

    async findAgentBySlug(slug): Promise<AgentRef | null> {
      return unwrap(
        await client.from("agents").select(AGENT_COLUMNS).eq("slug", slug).maybeSingle(),
      );
    },

    async listTasks(filter: TaskFilter): Promise<AgentTaskRow[]> {
      let query = byUrgency(liveTasks(client));

      // An explicit `status` wins; without one the caller gets open work only.
      if (filter.status !== undefined) query = query.eq("status", filter.status);
      else query = query.not("status", "in", inList(CLOSED_STATUSES));

      if (filter.projectId !== undefined) query = query.eq("project_id", filter.projectId);
      if (filter.assigneeId !== undefined) {
        query = filter.assigneeIsOwner
          ? query.or(`assignee_type.eq.admin,assignee_id.eq.${filter.assigneeId}`)
          : query.eq("assignee_id", filter.assigneeId);
      }
      if (filter.hitl !== undefined) query = query.eq("is_ai_blocker", filter.hitl);

      return taskRows(unwrapRows(await query.limit(filter.limit)));
    },

    async listOpenTasks(limit): Promise<AgentTaskRow[]> {
      const query = byUrgency(liveTasks(client)).not("status", "in", inList(CLOSED_STATUSES));
      return taskRows(unwrapRows(await query.limit(limit)));
    },

    async listTasksDueBefore(before, limit): Promise<AgentTaskRow[]> {
      return taskRows(
        unwrapRows(
          await liveTasks(client)
            .not("status", "in", inList(CLOSED_STATUSES))
            .lte("deadline_at", before)
            .order("deadline_at", { ascending: true })
            .limit(limit),
        ),
      );
    },

    async findTaskById(id): Promise<AgentTaskRow | null> {
      return unwrap(
        await client.from("tasks").select("*").eq("id", id).is("deleted_at", null).maybeSingle(),
      );
    },

    async findTasksByIds(ids): Promise<AgentTaskRow[]> {
      if (ids.length === 0) return [];
      return unwrapRows(
        await client
          .from("tasks")
          .select("*")
          .in("id", [...ids])
          .is("deleted_at", null),
      );
    },

    async findTasksByExternalRef(externalRef, exceptTaskId): Promise<AgentTaskRow[]> {
      return unwrapRows(
        await client
          .from("tasks")
          .select("*")
          .eq("external_ref", externalRef)
          .neq("id", exceptTaskId)
          .is("deleted_at", null),
      );
    },

    async listSubtasks(parentTaskId): Promise<AgentTaskRow[]> {
      // Read next to their parent, so an archived project does not hide them.
      return unwrapRows(
        await client
          .from("tasks")
          .select("*")
          .eq("parent_task_id", parentTaskId)
          .is("deleted_at", null)
          .is("archived_at", null),
      );
    },

    async listEvents(taskId, limit): Promise<TaskEventRow[]> {
      return unwrapRows(
        await client
          .from("task_events")
          .select("*")
          .eq("task_id", taskId)
          .order("created_at", { ascending: false })
          .order("id", { ascending: false })
          .limit(limit),
      );
    },

    async listPendingApprovalsForTask(taskId): Promise<ApprovalRow[]> {
      return unwrapRows(
        await client
          .from("approvals")
          .select("*")
          .eq("task_id", taskId)
          .eq("decision", "pending")
          .order("created_at", { ascending: true }),
      );
    },

    async listPendingApprovals(): Promise<ApprovalRow[]> {
      return unwrapRows(
        await client
          .from("approvals")
          .select("*")
          .eq("decision", "pending")
          .order("created_at", { ascending: true }),
      );
    },

    async findApproval(id): Promise<ApprovalRow | null> {
      return unwrap(await client.from("approvals").select("*").eq("id", id).maybeSingle());
    },

    async isMailGrant(id): Promise<boolean> {
      const { data, error } = await client
        .from("mail_grants")
        .select("id")
        .eq("id", id)
        .maybeSingle();
      // A database without migration 102 has no mail grants: nothing to refuse.
      if (error && (error.code === "PGRST205" || error.code === "42P01")) return false;
      return unwrap({ data, error }) !== null;
    },

    async listUndeliveredNotifications(): Promise<AtlasNotification[]> {
      return unwrapRows(
        await client
          .from("atlas_decisions")
          .select(NOTIFICATION_COLUMNS)
          // A critical alert that was held back or could not be sent waits here too (`channel`).
          .or("verdict.eq.notify,channel.eq.briefing")
          .is("notified_at", null)
          .order("created_at", { ascending: true }),
      );
    },

    async updateTask(id, patch: TaskUpdate): Promise<AgentTaskRow> {
      return unwrapRow(
        await client.from("tasks").update(patch).eq("id", id).select("*").single(),
        "tasks.update",
      );
    },

    async decideApproval(input): Promise<ApprovalDecision | null> {
      // ADR-0014 — one `security definer` transaction (migration 20260918000034). The RPC
      // is not in the generated types yet, so the client is narrowed to its untyped `rpc` for this
      // call — the same cast the ingest repository uses for `ingest_approval_request`.
      const rpc = client as unknown as {
        rpc: (
          name: string,
          args: Record<string, unknown>,
        ) => Promise<{ data: unknown; error: { code?: string; message: string } | null }>;
      };

      const { data, error } = await rpc.rpc("decide_approval", {
        p_approval_id: input.approvalId,
        p_decision: input.decision,
        p_answer_md: input.answerMd,
        p_decided_via: input.decidedVia,
        p_decided_at: input.decidedAt,
        p_actor: input.actor,
        p_payload: input.payload,
      });

      if (error !== null) throw error;

      const result = data as {
        decided: boolean;
        task_id?: string;
        approval_id?: string;
        decision?: "approved" | "rejected" | "answered";
      };
      if (!result.decided) return null;
      return {
        taskId: result.task_id ?? "",
        approvalId: result.approval_id ?? "",
        decision: result.decision ?? "approved",
      };
    },

    async insertEvent(row: TaskEventInsert): Promise<{ id: number }> {
      return unwrapRow(
        await client.from("task_events").insert(row).select("id").single(),
        "task_events.insert",
      );
    },

    async insertProjectNote(row: ProjectNoteInsert): Promise<{ id: string }> {
      return unwrapRow(
        await client.from("project_notes").insert(row).select("id").single(),
        "project_notes.insert",
      );
    },

    async markNotificationsDelivered(ids, at, channel) {
      if (ids.length === 0) return;
      unwrap(
        await client
          .from("atlas_decisions")
          .update({ notified_at: at, channel })
          .in("id", [...ids]),
      );
    },
  };
}
