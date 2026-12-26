/**
 * Client-side reimplementation of the `public.project_stats` view
 * (`supabase/migrations/20260916000005_views.sql`, docs/01-DATA-MODEL.md §4).
 *
 * The view is the source of truth; these functions must produce byte-identical rows so the
 * canvas can keep rendering from a Realtime-patched snapshot without re-querying it.
 *
 * ```sql
 * select
 *   p.id as project_id,
 *   count(t.id) filter (where t.status not in ('done','cancelled'))                     as pending_count,
 *   count(t.id) filter (where t.is_ai_blocker and t.status not in ('done','cancelled')) as hitl_count,
 *   count(t.id) filter (where t.status = 'in_progress' and t.assignee_type = 'ai')      as ai_working_count,
 *   min(t.priority) filter (where t.status not in ('done','cancelled'))                 as highest_priority,
 *   min(t.deadline_at) filter (where t.status not in ('done','cancelled'))              as nearest_deadline,
 *   count(t.id) filter (where t.status = 'done')                                        as done_count
 * from public.projects p
 * left join public.tasks t on t.project_id = p.id
 * group by p.id;
 * ```
 *
 * Semantics worth spelling out, because they are easy to get wrong:
 * - "open" means `status not in ('done','cancelled')` — `blocked`, `review` and `inbox` are open.
 * - `ai_working_count` has **no** open filter of its own; `in_progress` is already open, and an
 *   `is_ai_blocker` (HITL) task counts in both `hitl_count` and `ai_working_count` if it is
 *   `in_progress` and AI-assigned.
 * - `done_count` counts `done` only; `cancelled` tasks are counted nowhere.
 * - `min(...)` skips nulls, so a project whose open tasks all lack a deadline gets
 *   `nearest_deadline = null`, and a project with no open task gets `highest_priority = null`.
 * - The LEFT JOIN means a project with zero tasks still gets a row, with every count at 0.
 * - Tasks are never "archived" (no such column); only projects are, and the view does not
 *   filter archived projects out — that filtering happens in `./loaders`.
 */
import type { Enums } from "@/lib/db/types";
import type { ProjectRow, ProjectStats, ProjectStatsById, TaskRow } from "./types";

type TaskPriority = Enums<"task_priority">;
type TaskStatus = Enums<"task_status">;

/** `create type task_priority as enum ('urgent','high','medium','low')` — `min()` uses this order. */
const PRIORITY_ENUM_ORDER: readonly TaskPriority[] = ["urgent", "high", "medium", "low"];

const PRIORITY_INDEX: Record<TaskPriority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const CLOSED_STATUSES: ReadonlySet<TaskStatus> = new Set<TaskStatus>(["done", "cancelled"]);

/** `status not in ('done','cancelled')`. */
export const isOpenTask = (task: Pick<TaskRow, "status">): boolean =>
  !CLOSED_STATUSES.has(task.status);

/** `min(priority)` over the postgres enum order: urgent < high < medium < low. */
const minPriority = (a: TaskPriority | null, b: TaskPriority): TaskPriority =>
  a === null || PRIORITY_INDEX[b] < PRIORITY_INDEX[a] ? b : a;

/** `min(deadline_at)`; nulls are skipped, ties keep the first value seen (same instant anyway). */
const minDeadline = (a: string | null, b: string | null): string | null => {
  if (b === null) return a;
  if (a === null) return b;
  return Date.parse(b) < Date.parse(a) ? b : a;
};

const emptyStats = (projectId: string): ProjectStats => ({
  project_id: projectId,
  pending_count: 0,
  hitl_count: 0,
  ai_working_count: 0,
  highest_priority: null,
  nearest_deadline: null,
  done_count: 0,
  archived_count: 0,
});

/**
 * One `project_stats` row for `project`, from a list of tasks.
 *
 * `tasks` may be the whole task table: this filters on `project_id === project.id` itself,
 * reproducing the view's `left join tasks t on t.project_id = p.id`.
 */
export function computeProjectStats(
  project: Pick<ProjectRow, "id">,
  tasks: readonly TaskRow[],
): ProjectStats {
  let pending = 0;
  let hitl = 0;
  let aiWorking = 0;
  let done = 0;
  let archived = 0;
  let highestPriority: TaskPriority | null = null;
  let nearestDeadline: string | null = null;

  for (const task of tasks) {
    if (task.project_id !== project.id) continue;

    if (task.archived_at !== null) {
      archived += 1;
      continue;
    }

    const open = isOpenTask(task);

    if (open) {
      pending += 1;
      if (task.is_ai_blocker) hitl += 1;
      highestPriority = minPriority(highestPriority, task.priority);
      nearestDeadline = minDeadline(nearestDeadline, task.deadline_at);
    }

    if (task.status === "in_progress" && task.assignee_type === "ai") aiWorking += 1;
    if (task.status === "done") done += 1;
  }

  return {
    project_id: project.id,
    pending_count: pending,
    hitl_count: hitl,
    ai_working_count: aiWorking,
    highest_priority: highestPriority,
    nearest_deadline: nearestDeadline,
    done_count: done,
    archived_count: archived,
  };
}

/**
 * Every project's stats in one pass over `tasks` (O(projects + tasks), never per-project queries).
 * Projects with no tasks get an all-zero row, matching the view's LEFT JOIN.
 */
export function computeAllStats(
  projects: readonly Pick<ProjectRow, "id">[],
  tasks: readonly TaskRow[],
): ProjectStatsById {
  const byProject = new Map<string, TaskRow[]>();
  for (const project of projects) byProject.set(project.id, []);

  for (const task of tasks) {
    if (task.project_id === null) continue; // unfiled inbox task: no project row to join to
    byProject.get(task.project_id)?.push(task);
  }

  const stats: ProjectStatsById = {};
  for (const project of projects) {
    const projectTasks = byProject.get(project.id);
    stats[project.id] =
      projectTasks === undefined || projectTasks.length === 0
        ? emptyStats(project.id)
        : computeProjectStats(project, projectTasks);
  }
  return stats;
}

export { PRIORITY_ENUM_ORDER };
