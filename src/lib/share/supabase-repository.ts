/**
 * The PostgREST implementation of `ShareRepository`.
 *
 * The client is passed in — always the service-role one (docs/01 §5) — so this
 * module never reads the environment and stays importable from a test that
 * supplies a stub.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/db/types";

import {
  CLOSED_STATUSES,
  GUEST_COMPLETED_EVENT,
  isCompletionBy,
  type ProjectNote,
  type ProjectNoteInsert,
  type ProjectNotePatch,
  type ShareLink,
  type ShareRepository,
  type ShareTask,
  type TaskEventInsert,
} from "./repository";

/** Everything `share_links` holds except the hash itself. */
const LINK_COLUMNS =
  "id, label, scope, project_id, task_ids, can_complete, can_notes, expires_at, revoked_at";

function unwrap<T>(result: { data: T; error: { message: string } | null }): T {
  if (result.error) throw new Error(`supabase: ${result.error.message}`);
  return result.data;
}

function unwrapRow<T>(result: { data: T | null; error: { message: string } | null }, what: string) {
  const data = unwrap(result);
  if (data === null) throw new Error(`supabase: ${what} returned no row`);
  return data;
}

export function createSupabaseShareRepository(client: SupabaseClient<Database>): ShareRepository {
  return {
    async findLinkByHash(tokenHash): Promise<ShareLink | null> {
      return unwrap(
        await client
          .from("share_links")
          .select(LINK_COLUMNS)
          .eq("token_hash", tokenHash)
          .maybeSingle(),
      );
    },

    async touchLinkUse(id, at): Promise<void> {
      // Read-modify-write: `uses` is a counter nobody else contends for at guest
      // traffic volumes, and a lost increment must never fail the guest's write.
      const current = unwrap(
        await client.from("share_links").select("uses").eq("id", id).maybeSingle(),
      );
      unwrap(
        await client
          .from("share_links")
          .update({ uses: (current?.uses ?? 0) + 1, last_used_at: at })
          .eq("id", id),
      );
    },

    async listTasksForLink(link): Promise<ShareTask[]> {
      if (link.scope === "project") {
        if (link.project_id === null) return [];
        return (
          unwrap(
            await client
              .from("tasks")
              .select("*")
              .eq("project_id", link.project_id)
              .is("deleted_at", null)
              .is("archived_at", null)
              .not("status", "in", `(${CLOSED_STATUSES.join(",")})`),
          ) ?? []
        );
      }

      const ids = link.task_ids ?? [];
      if (ids.length === 0) return [];
      return (
        unwrap(
          await client
            .from("tasks")
            .select("*")
            .in("id", ids)
            .is("deleted_at", null)
            .is("archived_at", null),
        ) ?? []
      );
    },

    async getTask(id): Promise<ShareTask | null> {
      return unwrap(
        await client.from("tasks").select("*").eq("id", id).is("deleted_at", null).maybeSingle(),
      );
    },

    async completeTask(id, done, at): Promise<ShareTask> {
      return unwrapRow(
        await client
          .from("tasks")
          .update({ status: done ? "done" : "todo", completed_at: done ? at : null })
          .eq("id", id)
          .select("*")
          .single(),
        "tasks.update",
      );
    },

    async insertEvent(row: TaskEventInsert): Promise<void> {
      unwrap(await client.from("task_events").insert(row));
    },

    async wasClosedBy(taskId, actor): Promise<boolean> {
      const last = unwrap(
        await client
          .from("task_events")
          .select("type, actor, payload")
          .eq("task_id", taskId)
          .in("type", ["status", GUEST_COMPLETED_EVENT])
          .order("id", { ascending: false })
          .limit(1)
          .maybeSingle(),
      );
      return last !== null && isCompletionBy(last, actor);
    },

    async getProjectName(id): Promise<string | null> {
      const row = unwrap(await client.from("projects").select("name").eq("id", id).maybeSingle());
      return row?.name ?? null;
    },

    /* --------------------------- Notes --------------------------- */

    async listProjectNotes(projectId, limit): Promise<ProjectNote[]> {
      // `(project_id, created_at desc)` is exactly the index `20260916000024` creates.
      return (
        unwrap(
          await client
            .from("project_notes")
            .select("*")
            .eq("project_id", projectId)
            .eq("is_money", false)
            .order("created_at", { ascending: false })
            .limit(limit),
        ) ?? []
      );
    },

    async insertProjectNote(row: ProjectNoteInsert): Promise<ProjectNote> {
      return unwrapRow(
        await client.from("project_notes").insert(row).select("*").single(),
        "project_notes.insert",
      );
    },

    async getProjectNote(id): Promise<ProjectNote | null> {
      return unwrap(
        await client
          .from("project_notes")
          .select("*")
          .eq("id", id)
          .eq("is_money", false)
          .maybeSingle(),
      );
    },

    async updateProjectNote(id, patch: ProjectNotePatch): Promise<ProjectNote> {
      return unwrapRow(
        await client.from("project_notes").update(patch).eq("id", id).select("*").single(),
        "project_notes.update",
      );
    },

    async deleteProjectNote(id): Promise<void> {
      unwrap(await client.from("project_notes").delete().eq("id", id));
    },
  };
}
