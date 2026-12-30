/**
 * The database surface the guest share handlers need (docs/02 §5).
 *
 * Guests never hold a Supabase session: every read and write below runs through
 * the service-role client and the scope is enforced in TypeScript (docs/01 §5).
 * Keeping it behind an interface means `service.ts` has no PostgREST in it and
 * the unit tests run against `createMemoryShareRepository()`.
 */
import type { ShareLinkRecord } from "@/lib/auth/share-token";
import type { Json, Tables, TablesInsert } from "@/lib/db/types";
import type { TaskRow } from "@/lib/tasks/sort";

export type TaskEventInsert = TablesInsert<"task_events">;

/** `project_notes` rows, reached through a link whose `can_notes` is true. */
export type ProjectNote = Tables<"project_notes">;
export type ProjectNoteInsert = TablesInsert<"project_notes">;
export type ProjectNotePatch = Pick<Partial<ProjectNote>, "body_md" | "category" | "tags">;

/**
 * `share_links`, plus the `label` the guest page shows as its heading.
 * `token_hash` is deliberately absent: nothing above the repository needs it.
 */
export interface ShareLink extends ShareLinkRecord {
  label: string;
  /** May the holder read and write the project's notes? Independent of `can_complete`. */
  can_notes: boolean;
}

/**
 * Full `tasks` rows. They stay internal — `service.ts` sorts them with
 * `sortByAbsoluteUrgency` and then projects them onto the six fields
 * `shareTaskSchema` allows a guest to see.
 */
export type ShareTask = TaskRow;

/** Statuses a `project`-scoped link hides: docs/02 §5 says "all open tasks". */
export const CLOSED_STATUSES = [
  "done",
  "cancelled",
] as const satisfies readonly TaskRow["status"][];

/** `task_events.type` of a guest's tick (docs/01 §3, docs/02 §5). */
export const GUEST_COMPLETED_EVENT = "guest.completed";

/** Is this event `actor` ticking the task (`payload.done`), not un-ticking it? */
export function isCompletionBy(
  event: { readonly type: string; readonly actor: string; readonly payload: Json },
  actor: string,
): boolean {
  const { payload } = event;
  return (
    event.type === GUEST_COMPLETED_EVENT &&
    event.actor === actor &&
    typeof payload === "object" &&
    payload !== null &&
    !Array.isArray(payload) &&
    payload["done"] === true
  );
}

export interface ShareRepository {
  /** `share_links` by `sha256(token || pepper)` — the only way in. */
  findLinkByHash(tokenHash: string): Promise<ShareLink | null>;
  /** Bumps `uses` and `last_used_at` after a successful guest write (docs/02 §5). */
  touchLinkUse(id: string, at: string): Promise<void>;
  /**
   * Scope `project` → the project's open tasks; scope `task_list` → exactly the
   * listed ids, whatever their status (the admin picked them by hand).
   */
  listTasksForLink(link: ShareLink): Promise<ShareTask[]>;
  getTask(id: string): Promise<ShareTask | null>;
  /** Sets `status` (and `completed_at`) on one task; returns the stored row. */
  completeTask(id: string, done: boolean, at: string): Promise<ShareTask>;
  insertEvent(row: TaskEventInsert): Promise<void>;
  /**
   * Whether the task's last status change was `actor` completing it: the newest `status` or
   * `guest.completed` event. (The status trigger writes its row first, the guest's follows.)
   */
  wasClosedBy(taskId: string, actor: string): Promise<boolean>;
  /** `projects.name`, shown above the list. Null for a `task_list` link. */
  getProjectName(id: string): Promise<string | null>;

  /* ---------------------------- Notes ---------------------------- */

  /** One project's notes, newest first, capped by the caller. */
  /** Never one filed under Money (ADR-0032 D5); nor does `getProjectNote` find one. */
  listProjectNotes(projectId: string, limit: number): Promise<ProjectNote[]>;
  insertProjectNote(row: ProjectNoteInsert): Promise<ProjectNote>;
  /**
   * One note by id, or null. The *caller* checks it belongs to the link's project **and** carries
   * the link's own `share_link_id` — the repository deliberately does no filtering, so the 404 and
   * the 403 are decided in one readable place (`./notes.ts`).
   */
  getProjectNote(id: string): Promise<ProjectNote | null>;
  updateProjectNote(id: string, patch: ProjectNotePatch): Promise<ProjectNote>;
  deleteProjectNote(id: string): Promise<void>;
}
