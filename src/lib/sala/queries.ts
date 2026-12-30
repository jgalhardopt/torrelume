import "server-only";

/**
 * The Sala de controlo's reads. All of them go through the cookie-backed client, so
 * RLS decides what comes back, exactly as on the canvas, Aprovações and Atividade; nothing here
 * writes, and no table, view or route is new.
 *
 * Seven reads run together. Each block of the page depends on some of them and fails on its own:
 * a broken `task_events` read blanks Atividade and Projetos, never Esperam por mim. A block whose
 * inputs did not all arrive is an error, never a shorter list (a wrong count is worse than none).
 *
 * Every read names its columns. The tasks read no longer takes every task ever made
 * with its descriptions and results: it takes the open ones, plus the ones changed inside the
 * activity window (the only closed tasks a block looks at), without the long text. Tasks and
 * approvals are counted, so they are read whole (`readAll`); the rest is bounded.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { FeedItem } from "@/lib/activity/feed";
import { loadFeed } from "@/lib/activity/load";
import { readAll } from "@/lib/db/read-all";
import type { Database } from "@/lib/db/types";
import { createClient } from "@/lib/supabase/server";

import {
  ACTIVITY_WINDOW_MS,
  buildMine,
  buildProjects,
  buildWaiting,
  type MineItem,
  type ProjectMark,
  type ProjectSummary,
  type SalaAgent,
  type SalaApproval,
  type SalaProject,
  type SalaTask,
  type TaskMark,
  type WaitingItem,
} from "./model";

type Client = SupabaseClient<Database>;

export type BlockResult<T> = { readonly ok: true; readonly data: T } | { readonly ok: false };

export interface SalaData {
  readonly waiting: BlockResult<readonly WaitingItem[]>;
  readonly mine: BlockResult<readonly MineItem[]>;
  readonly projects: BlockResult<readonly ProjectSummary[]>;
  readonly activity: BlockResult<readonly FeedItem[]>;
}

/** The Atividade block's length. */
export const ACTIVITY_LIMIT = 20;

/**
 * Read a few more raw events than the block shows: the feed folds the trigger's twin status rows
 * into one (`buildFeed`), so 20 raw rows can be fewer than 20 lines.
 */
const ACTIVITY_READ = 40;

/**
 * A ceiling on the "last activity" window reads; a busy week stays well under it. 1000 is also
 * PostgREST's `max_rows`, the cap that applied anyway (it was set to 2000, which never happened).
 */
const MARKS_LIMIT = 1000;

/** The agents and people tasks are assigned to (for who is asking). */
const AGENTS_LIMIT = 500;

/**
 * The task columns the blocks read: everything but the long text and the bookkeeping. One literal
 * (not joined), so supabase-js can type the rows from it.
 */
const TASK_COLUMNS =
  "id, title, status, priority, project_id, parent_task_id, assignee_type, assignee_id, is_ai_blocker, deadline_at, created_at, updated_at, origin, source";

type TaskColumns = Pick<
  SalaTask,
  | "id"
  | "title"
  | "status"
  | "priority"
  | "project_id"
  | "parent_task_id"
  | "assignee_type"
  | "assignee_id"
  | "is_ai_blocker"
  | "deadline_at"
  | "created_at"
  | "updated_at"
  | "origin"
  | "source"
>;

/** A task row as the model types it, the columns not read set to their empty values. */
function toSalaTask(row: TaskColumns): SalaTask {
  return {
    ...row,
    description_md: "",
    result_md: null,
    metadata: {},
    external_ref: null,
    idempotency_key: null,
    repo_id: null,
    created_by: null,
    edited_by: null,
    sort_order: 0,
    started_at: null,
    completed_at: null,
    archived_at: null,
    deleted_at: null,
  };
}

const FAILED = { ok: false } as const;

type Read<T> = BlockResult<T[]>;

/**
 * One PostgREST read as a result: a returned error and a thrown one (while building the query or
 * awaiting it) are the same failure.
 */
async function read<T>(
  query: () => PromiseLike<{
    data: T[] | null;
    error: { readonly message: string } | null;
  }>,
  what: string,
): Promise<Read<T>> {
  try {
    const { data, error } = await query();
    if (error !== null) {
      console.error(`torrelume control room: failed to load ${what} — ${error.message}`);
      return FAILED;
    }
    return { ok: true, data: data ?? [] };
  } catch (error) {
    console.error(`torrelume control room: failed to load ${what}`, error);
    return FAILED;
  }
}

/** The last events with their task and project names: the Atividade page's read, shorter. */
async function loadActivity(supabase: Client): Promise<BlockResult<readonly FeedItem[]>> {
  const feed = await loadFeed(supabase, { limit: ACTIVITY_READ });
  return feed.ok ? { ok: true, data: feed.items.slice(0, ACTIVITY_LIMIT) } : FAILED;
}

/** `(admin)/layout.tsx` has already gated the route; RLS answers for the admin session only. */
export async function loadSala(now: Date): Promise<SalaData> {
  let supabase: Client;
  try {
    supabase = await createClient();
  } catch (error) {
    console.error("torrelume control room: no Supabase client", error);
    return { waiting: FAILED, mine: FAILED, projects: FAILED, activity: FAILED };
  }
  const since = new Date(now.getTime() - ACTIVITY_WINDOW_MS).toISOString();

  const [projects, taskRows, approvals, events, notes, agents, activity] = await Promise.all([
    // Not archived, the canvas's rule (`getGraph`); paused ones stay for names and HITL context.
    read<SalaProject>(
      () =>
        supabase
          .from("projects")
          .select("id, name, status, phase_updated_at")
          .is("archived_at", null)
          .neq("status", "archived")
          .order("name", { ascending: true }),
      "projects",
    ),
    // The canvas's task set (not soft-deleted; not archived, ADR-0008), open or changed
    // inside the window: what the blocks count, and the closed tasks' share of "last activity".
    read<TaskColumns>(
      () =>
        readAll(() =>
          supabase
            .from("tasks")
            .select(TASK_COLUMNS)
            .is("deleted_at", null)
            .is("archived_at", null)
            .or(`status.not.in.(done,cancelled),updated_at.gte.${since}`),
        ),
      "tasks",
    ),
    // The Approvals page's read: every pending approval (`buildWaiting` puts the oldest first).
    read<SalaApproval>(
      () =>
        readAll(() =>
          supabase
            .from("approvals")
            .select("id, task_id, question, created_at")
            .eq("decision", "pending"),
        ),
      "approvals",
    ),
    read<TaskMark>(
      () =>
        supabase
          .from("task_events")
          .select("task_id, created_at")
          .gte("created_at", since)
          .order("created_at", { ascending: false })
          .limit(MARKS_LIMIT),
      "recent task events",
    ),
    read<ProjectMark>(
      () =>
        supabase
          .from("project_notes")
          .select("project_id, created_at")
          .gte("created_at", since)
          .order("created_at", { ascending: false })
          .limit(MARKS_LIMIT),
      "recent project notes",
    ),
    read<SalaAgent>(
      () => supabase.from("agents").select("id, name, slug, kind, created_at").limit(AGENTS_LIMIT),
      "agents",
    ),
    loadActivity(supabase),
  ]);

  const tasks: Read<SalaTask> = taskRows.ok
    ? { ok: true, data: taskRows.data.map(toSalaTask) }
    : FAILED;
  // Without the names, who asks is left out (never guessed): the list itself still stands.
  const agentRows = agents.ok ? agents.data : [];

  const waiting: BlockResult<readonly WaitingItem[]> =
    approvals.ok && tasks.ok && projects.ok
      ? { ok: true, data: buildWaiting(approvals.data, tasks.data, projects.data, agentRows) }
      : FAILED;

  // Para mim and Projetos follow the canvas: a task of an archived project is not on the board.
  const visible = projects.ok ? new Set(projects.data.map((project) => project.id)) : null;
  const boardTasks =
    tasks.ok && visible !== null
      ? tasks.data.filter((task) => task.project_id === null || visible.has(task.project_id))
      : null;

  // The agents say which row is the owner's; without them the list would be short, not empty.
  const mine: BlockResult<readonly MineItem[]> =
    boardTasks !== null && projects.ok && agents.ok
      ? { ok: true, data: buildMine(boardTasks, projects.data, now, agentRows) }
      : FAILED;

  const projectRows: BlockResult<readonly ProjectSummary[]> =
    boardTasks !== null && projects.ok && waiting.ok && events.ok && notes.ok
      ? {
          ok: true,
          data: buildProjects({
            projects: projects.data,
            tasks: boardTasks,
            waiting: waiting.data,
            events: events.data,
            notes: notes.data,
            now,
          }),
        }
      : FAILED;

  return { waiting, mine, projects: projectRows, activity };
}
