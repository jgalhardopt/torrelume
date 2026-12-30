/**
 * In-memory `ShareRepository` for the unit and route tests.
 *
 * It models only what Postgres guarantees and the service relies on: the
 * `token_hash` unique index and the `status` filter behind a `project` link.
 * Triggers (`updated_at`, the status audit row — docs/01 §4) are deliberately
 * not simulated, so the service can never come to depend on them.
 */
import { tr } from "@/i18n/pages";
import type { Json } from "@/lib/db/types";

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

export interface MemoryEvent {
  task_id: string;
  type: string;
  actor: string;
  payload: Json;
}

export interface MemoryShareState {
  links: { link: ShareLink; token_hash: string; uses: number; last_used_at: string | null }[];
  tasks: ShareTask[];
  events: MemoryEvent[];
  projects: { id: string; name: string }[];
  /** `project_notes`, newest last (the repository reverses on read). */
  notes: ProjectNote[];
}

export interface MemoryShareRepository extends ShareRepository {
  state: MemoryShareState;
}

let counter = 0;
/** Deterministic, uuid-shaped ids so the `z.uuid()` response checks pass. */
function newUuid(): string {
  counter += 1;
  return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
}

export function makeShareLink(overrides: Partial<ShareLink> = {}): ShareLink {
  return {
    id: newUuid(),
    label: "Lista de convidado",
    scope: "project",
    project_id: null,
    task_ids: null,
    can_complete: true,
    can_notes: false,
    expires_at: null,
    revoked_at: null,
    ...overrides,
  };
}

export function makeProjectNote(overrides: Partial<ProjectNote> = {}): ProjectNote {
  return {
    id: newUuid(),
    project_id: "00000000-0000-4000-8000-000000000000",
    body_md: "Nota",
    category: "note",
    tags: [],
    source: "text",
    author_kind: "admin",
    author_label: "admin",
    // No token by default, so a fixture note is not guest-editable.
    author_token_hash: null,
    author_profile_id: null,
    is_money: false,
    share_link_id: null,
    created_at: "2026-09-01T00:00:00.000Z",
    updated_at: "2026-09-01T00:00:00.000Z",
    ...overrides,
  };
}

export function makeShareTask(overrides: Partial<ShareTask> = {}): ShareTask {
  return {
    id: newUuid(),
    project_id: null,
    parent_task_id: null,
    title: tr("Task"),
    description_md: "",
    status: "todo",
    priority: "medium",
    is_ai_blocker: false,
    assignee_type: "unassigned",
    assignee_id: null,
    repo_id: null,
    created_by: null,
    edited_by: null,
    origin: "ui",
    source: null,
    external_ref: null,
    idempotency_key: null,
    deadline_at: null,
    result_md: null,
    metadata: {},
    sort_order: 0,
    started_at: null,
    completed_at: null,
    archived_at: null,
    deleted_at: null,
    created_at: "2026-09-01T00:00:00.000Z",
    updated_at: "2026-09-01T00:00:00.000Z",
    ...overrides,
  };
}

export interface MemoryShareSeed {
  links?: { link: ShareLink; token_hash: string }[];
  tasks?: ShareTask[];
  projects?: { id: string; name: string }[];
  notes?: ProjectNote[];
}

export function createMemoryShareRepository(seed: MemoryShareSeed = {}): MemoryShareRepository {
  const state: MemoryShareState = {
    links: (seed.links ?? []).map(({ link, token_hash }) => ({
      link,
      token_hash,
      uses: 0,
      last_used_at: null,
    })),
    tasks: [...(seed.tasks ?? [])],
    events: [],
    projects: [...(seed.projects ?? [])],
    notes: [...(seed.notes ?? [])],
  };

  const closed = new Set<string>(CLOSED_STATUSES);

  return {
    state,

    async findLinkByHash(tokenHash) {
      return state.links.find((row) => row.token_hash === tokenHash)?.link ?? null;
    },

    async touchLinkUse(id, at) {
      const row = state.links.find((entry) => entry.link.id === id);
      if (!row) return;
      row.uses += 1;
      row.last_used_at = at;
    },

    async listTasksForLink(link) {
      if (link.scope === "project") {
        if (link.project_id === null) return [];
        return state.tasks.filter(
          (task) =>
            task.project_id === link.project_id &&
            task.archived_at === null &&
            !closed.has(task.status),
        );
      }
      const ids = new Set(link.task_ids ?? []);
      return state.tasks.filter((task) => ids.has(task.id) && task.archived_at === null);
    },

    async getTask(id) {
      return state.tasks.find((task) => task.id === id) ?? null;
    },

    async completeTask(id, done, at) {
      const task = state.tasks.find((entry) => entry.id === id);
      if (!task) throw new Error(`memory: task ${id} not found`);
      task.status = done ? "done" : "todo";
      task.completed_at = done ? at : null;
      task.updated_at = at;
      return task;
    },

    async insertEvent(row: TaskEventInsert) {
      state.events.push({
        task_id: row.task_id,
        type: row.type,
        actor: row.actor,
        payload: row.payload ?? {},
      });
    },

    async wasClosedBy(taskId, actor) {
      const last = state.events.findLast(
        (event) =>
          event.task_id === taskId &&
          (event.type === "status" || event.type === GUEST_COMPLETED_EVENT),
      );
      return last !== undefined && isCompletionBy(last, actor);
    },

    async getProjectName(id) {
      return state.projects.find((project) => project.id === id)?.name ?? null;
    },

    /* --------------------------- Notes --------------------------- */

    async listProjectNotes(projectId, limit) {
      return state.notes
        .filter((note) => note.project_id === projectId && !note.is_money)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, limit);
    },

    async insertProjectNote(row: ProjectNoteInsert) {
      // Only the columns the service actually sets; the rest take their migration defaults, the
      // same way Postgres would.
      const note = makeProjectNote({
        project_id: row.project_id,
        body_md: row.body_md,
        ...(row.category === undefined ? {} : { category: row.category }),
        ...(row.tags === undefined ? {} : { tags: row.tags }),
        ...(row.source === undefined ? {} : { source: row.source }),
        ...(row.author_kind === undefined ? {} : { author_kind: row.author_kind }),
        ...(row.author_label === undefined ? {} : { author_label: row.author_label }),
        ...(row.author_token_hash === undefined
          ? {}
          : { author_token_hash: row.author_token_hash }),
        ...(row.share_link_id === undefined ? {} : { share_link_id: row.share_link_id }),
        ...(row.created_at === undefined ? {} : { created_at: row.created_at }),
        ...(row.updated_at === undefined ? {} : { updated_at: row.updated_at }),
      });
      state.notes.push(note);
      return note;
    },

    async getProjectNote(id) {
      return state.notes.find((note) => note.id === id && !note.is_money) ?? null;
    },

    async updateProjectNote(id, patch: ProjectNotePatch) {
      const note = state.notes.find((entry) => entry.id === id);
      if (!note) throw new Error(`memory: note ${id} not found`);
      if (patch.body_md !== undefined) note.body_md = patch.body_md;
      if (patch.category !== undefined) note.category = patch.category;
      if (patch.tags !== undefined) note.tags = patch.tags;
      return note;
    },

    async deleteProjectNote(id) {
      const index = state.notes.findIndex((note) => note.id === id);
      if (index >= 0) state.notes.splice(index, 1);
    },
  };
}
