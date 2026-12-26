/**
 * ADR-0020 CR1, decision 8 — the Sala de controlo's pure core.
 *
 * The page reads five existing tables (projects, tasks, approvals, task_events, project_notes)
 * through the admin session's RLS; everything it decides about those rows lives here, so the
 * orderings, the "parado" rule and the five-item cap are unit-tested without Supabase:
 *
 *   Esperam por mim  pending approvals + open HITL tasks without one, oldest first, "n / 5"
 *   Para mim         open tasks assigned to the owner (not HITL), overdue → today → by deadline → rest
 *   Projetos         one row per active project; waiting on the owner → parado → most recent activity
 *
 * Words are pt-PT (AO90); dates and lengths of time go through `@/lib/format`.
 */
import { langTag } from "@/i18n/config";
import { tr } from "@/i18n/pages";
import { INBOX_PARAM } from "@/components/shell/nav-items";
import { localDayKey } from "@/lib/activity/feed";
import { isAssignedToOwner, ownerAgent, type OwnerCandidate } from "@/lib/agents/owner";
import type { ProjectRow, TaskRow } from "@/lib/data/types";
import { actorLabel, formatDate } from "@/lib/format";
import { taskCreator } from "@/lib/tasks/creator";
import { PRIORITY_RANK } from "@/lib/tasks/sort";

const DAY_MS = 24 * 60 * 60 * 1000;

/* -------------------------------------------------------------------------- */
/* Rows as the loader reads them                                              */
/* -------------------------------------------------------------------------- */

export type SalaTask = TaskRow;
export type SalaProject = Pick<ProjectRow, "id" | "name" | "status" | "phase_updated_at">;

export interface SalaApproval {
  readonly id: string;
  readonly task_id: string;
  readonly question: string;
  readonly created_at: string;
}

/** An agent (or a person in `agents`) a task can be assigned to: the name the list shows. */
export interface SalaAgent extends OwnerCandidate {
  readonly name: string;
  readonly slug: string;
}

/** One dated thing that happened to a task (`task_events`) or a project (`project_notes`). */
export interface TaskMark {
  readonly task_id: string;
  readonly created_at: string;
}
export interface ProjectMark {
  readonly project_id: string;
  readonly created_at: string;
}

/** `status not in ('done','cancelled')` — the one definition of open work (docs/01 §3). */
export function isOpen(task: Pick<TaskRow, "status">): boolean {
  return task.status !== "done" && task.status !== "cancelled";
}

function time(iso: string | null | undefined): number {
  if (iso === null || iso === undefined) return Number.NaN;
  return Date.parse(iso);
}

/** Older first (`newest`: newer first); a missing or unparseable instant sorts last either way. */
function compareInstant(a: string | null, b: string | null, newest = false): number {
  const left = time(a);
  const right = time(b);
  const leftOk = Number.isFinite(left);
  const rightOk = Number.isFinite(right);
  if (leftOk && rightOk) return newest ? right - left : left - right;
  if (leftOk) return -1;
  if (rightOk) return 1;
  return 0;
}

/* -------------------------------------------------------------------------- */
/* Esperam por mim                                                            */
/* -------------------------------------------------------------------------- */

/** The queue limit of ADR-0020 CR6 (`app_settings.queue.cap = 5` once that lands). */
export const QUEUE_CAP = 5;

export type WaitingKind = "approval" | "task";

export interface WaitingItem {
  readonly kind: WaitingKind;
  /** The approval's id, or the task's for a HITL task with no pending approval. */
  readonly id: string;
  readonly taskId: string;
  /** What is asked: the approval's question, or the HITL task's title. */
  readonly title: string;
  /**
   * Who asks, as plain text ("Hermes Dev", "Agente builder-1", "Atlas"); `null` when unknown or
   * when it would be the owner, who is the one being asked (`askerOf`).
   */
  readonly by: string | null;
  readonly projectId: string | null;
  readonly projectName: string | null;
  /** Since when it has waited (ISO). */
  readonly since: string;
}

/** Oldest first; on a tie an approval before a task, then by id, so the order is stable. */
export function sortWaiting(items: readonly WaitingItem[]): WaitingItem[] {
  return [...items].sort(
    (a, b) =>
      compareInstant(a.since, b.since) ||
      (a.kind === b.kind ? 0 : a.kind === "approval" ? -1 : 1) ||
      a.id.localeCompare(b.id),
  );
}

/**
 * Who is asking the owner. `approvals` has no requester column, and the task's creator
 * is not the asker: the owner creates a task, gives it to an agent, and the agent is the one blocked.
 * So: the task's assignee when it is an agent or a person (by the name the list shows, from
 * `agents`); with no assignee of that kind, the creator, unless that is the owner himself (the line is
 * dropped: "from the owner" on something the owner must answer says nothing). An assigned agent
 * whose name is not known (its read failed) is not guessed from the creator either.
 */
export function askerOf(
  task: SalaTask | undefined,
  agentNames: ReadonlyMap<string, string>,
  ownerAssigned = false,
): string | null {
  if (task === undefined) return null;
  if (!ownerAssigned && (task.assignee_type === "ai" || task.assignee_type === "human")) {
    if (task.assignee_id !== null) return agentNames.get(task.assignee_id) ?? null;
  }
  const creator = taskCreator(task);
  switch (creator.kind) {
    case "owner":
      return null;
    case "system":
      return tr("System");
    case "guest":
      return tr("Guest");
    case "agent":
      // The same words as Atividade: an agent keeps its kind.
      return actorLabel(`agent:${creator.label}`);
    default:
      return creator.label;
  }
}

/**
 * Every pending approval, plus every open HITL task (`is_ai_blocker`) that has no pending
 * approval of its own: the same task never shows twice. An approval waits since it was asked;
 * a HITL task since it was created (no column records when the flag was raised). It is wider
 * than the bar's "Aprovações n", which counts the approval requests /approvals lists: the
 * summary line names the two parts ("3 pedidos de aprovação e 1 tarefa bloqueada sem pedido").
 */
export function buildWaiting(
  approvals: readonly SalaApproval[],
  tasks: readonly SalaTask[],
  projects: readonly SalaProject[],
  agents: readonly SalaAgent[] = [],
): WaitingItem[] {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const projectName = new Map(projects.map((project) => [project.id, project.name]));
  const agentNames = new Map(agents.map((agent) => [agent.id, agent.name]));
  const nameOf = (id: string | null): string | null =>
    id === null ? null : (projectName.get(id) ?? null);

  const ownerId = ownerAgent(agents)?.id ?? null;
  const asker = (task: SalaTask | undefined): string | null =>
    askerOf(task, agentNames, task !== undefined && isAssignedToOwner(task, ownerId));

  const asked = new Set<string>();
  const items: WaitingItem[] = approvals.map((approval) => {
    asked.add(approval.task_id);
    const task = taskById.get(approval.task_id);
    const projectId = task?.project_id ?? null;
    return {
      kind: "approval",
      id: approval.id,
      taskId: approval.task_id,
      title: approval.question,
      by: asker(task),
      projectId,
      projectName: nameOf(projectId),
      since: approval.created_at,
    };
  });

  for (const task of tasks) {
    if (!task.is_ai_blocker || !isOpen(task) || asked.has(task.id)) continue;
    items.push({
      kind: "task",
      id: task.id,
      taskId: task.id,
      title: task.title,
      by: asker(task),
      projectId: task.project_id,
      projectName: nameOf(task.project_id),
      since: task.created_at,
    });
  }

  return sortWaiting(items);
}

export type QueueState = "ok" | "full" | "over";

export interface QueueCount {
  /** "3 / 5" */
  readonly label: string;
  /** `full` at the cap, `over` past it (the urgency colour), `ok` below. */
  readonly state: QueueState;
}

export function queueCount(count: number, cap: number = QUEUE_CAP): QueueCount {
  const safe = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  const state: QueueState = safe > cap ? "over" : safe === cap ? "full" : "ok";
  return { label: `${safe} / ${cap}`, state };
}

/* -------------------------------------------------------------------------- */
/* Para mim                                                                   */
/* -------------------------------------------------------------------------- */

/** How many rows "Para mim" shows before "Mostrar todas". */
export const MINE_VISIBLE = 10;

export type DeadlineBucket = "overdue" | "today" | "later" | "none";

const BUCKET_RANK: Readonly<Record<DeadlineBucket, number>> = {
  overdue: 0,
  today: 1,
  later: 2,
  none: 3,
};

/**
 * Where a deadline stands at `now`: past it (overdue starts strictly after, as `formatDeadline`
 * has it), later on the same Lisbon calendar day, any later day, or no deadline at all.
 */
export function deadlineBucket(deadline: string | null, now: Date): DeadlineBucket {
  const at = time(deadline);
  if (!Number.isFinite(at)) return "none";
  if (at < now.getTime()) return "overdue";
  return localDayKey(at) === localDayKey(now) ? "today" : "later";
}

export interface MineItem {
  /** Trimmed of the long text columns: the client only needs the row's identity and state. */
  readonly task: SalaTask;
  readonly projectName: string | null;
  readonly bucket: DeadlineBucket;
}

/**
 * Overdue first, then due today, then by deadline, then the tasks with none. Inside a bucket:
 * the nearer deadline, then the higher priority, then the older task, then the id.
 */
export function sortMine<
  T extends Pick<SalaTask, "id" | "deadline_at" | "priority" | "created_at">,
>(tasks: readonly T[], now: Date): T[] {
  return [...tasks].sort(
    (a, b) =>
      BUCKET_RANK[deadlineBucket(a.deadline_at, now)] -
        BUCKET_RANK[deadlineBucket(b.deadline_at, now)] ||
      compareInstant(a.deadline_at, b.deadline_at) ||
      PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] ||
      compareInstant(a.created_at, b.created_at) ||
      a.id.localeCompare(b.id),
  );
}

/** The row without the columns that can run to pages (descriptions, results, metadata). */
function slim(task: SalaTask): SalaTask {
  return { ...task, description_md: "", result_md: null, metadata: {} };
}

/**
 * Open tasks assigned to the owner. A HITL task is left out: it already waits in "Esperam por mim",
 * where it is answered, not ticked off.
 */
export function buildMine(
  tasks: readonly SalaTask[],
  projects: readonly SalaProject[],
  now: Date,
  agents: readonly SalaAgent[] = [],
): MineItem[] {
  const projectName = new Map(projects.map((project) => [project.id, project.name]));
  const ownerId = ownerAgent(agents)?.id ?? null;
  const mine = tasks.filter(
    (task) => isAssignedToOwner(task, ownerId) && isOpen(task) && !task.is_ai_blocker,
  );
  return sortMine(mine, now).map((task) => ({
    task: slim(task),
    projectName: task.project_id === null ? null : (projectName.get(task.project_id) ?? null),
    bucket: deadlineBucket(task.deadline_at, now),
  }));
}

/* -------------------------------------------------------------------------- */
/* Projetos                                                                   */
/* -------------------------------------------------------------------------- */

/** A project with open tasks and nothing done on it for this long is "parado". */
export const STALLED_AFTER_MS = 7 * DAY_MS;

/** How far back the loader reads events and notes: past the "parado" line, with a day to spare. */
export const ACTIVITY_WINDOW_MS = STALLED_AFTER_MS + DAY_MS;

/**
 * Parado: open tasks and no activity for 7 days or more. A project with no open task is never
 * parado (it may simply be finished); one with open tasks and no recorded activity at all is.
 */
export function isStalled(open: number, lastActivityAt: string | null, now: Date): boolean {
  if (open <= 0) return false;
  const at = time(lastActivityAt);
  if (!Number.isFinite(at)) return true;
  return now.getTime() - at >= STALLED_AFTER_MS;
}

/**
 * The latest sign of life per project: any of its tasks changing (`tasks.updated_at`, which
 * every status change, edit and completion moves), an event on one of its tasks (a comment does
 * not touch the row), a note on the project, or a phase change.
 */
export function lastActivityByProject(input: {
  readonly projects: readonly SalaProject[];
  readonly tasks: readonly SalaTask[];
  readonly events: readonly TaskMark[];
  readonly notes: readonly ProjectMark[];
}): Map<string, string> {
  const latest = new Map<string, string>();
  const bump = (projectId: string | null, at: string | null): void => {
    if (projectId === null || !Number.isFinite(time(at))) return;
    const current = latest.get(projectId);
    if (current === undefined || time(at) > time(current)) latest.set(projectId, at as string);
  };

  const projectOfTask = new Map<string, string | null>();
  for (const task of input.tasks) {
    projectOfTask.set(task.id, task.project_id);
    bump(task.project_id, task.updated_at);
  }
  for (const event of input.events)
    bump(projectOfTask.get(event.task_id) ?? null, event.created_at);
  for (const note of input.notes) bump(note.project_id, note.created_at);
  for (const project of input.projects) bump(project.id, project.phase_updated_at);

  return latest;
}

export interface ProjectSummary {
  readonly id: string;
  readonly name: string;
  /** Open tasks. */
  readonly open: number;
  /** Items in "Esperam por mim" that belong to this project. */
  readonly waiting: number;
  /** Tasks an agent is working on (`in_progress`, assigned to an agent: `project_stats`). */
  readonly agents: number;
  readonly lastActivityAt: string | null;
  readonly stalled: boolean;
}

function group(row: ProjectSummary): number {
  if (row.waiting > 0) return 0;
  if (row.stalled) return 1;
  return 2;
}

/** Waiting on the owner first, then parado, then the most recent activity; then by name. */
export function sortProjects(rows: readonly ProjectSummary[]): ProjectSummary[] {
  return [...rows].sort(
    (a, b) =>
      group(a) - group(b) ||
      compareInstant(a.lastActivityAt, b.lastActivityAt, true) ||
      a.name.localeCompare(b.name, langTag()),
  );
}

/**
 * The Projetos table lists the projects with something open (a task, or a request on one);
 * the others are counted in one quiet line under it instead of rows of zeros.
 */
export function splitProjects(rows: readonly ProjectSummary[]): {
  readonly busy: ProjectSummary[];
  readonly idle: number;
} {
  const busy = rows.filter((row) => row.open > 0 || row.waiting > 0);
  return { busy, idle: rows.length - busy.length };
}

/** One row per active project (`status = 'active'`; paused and archived ones are left out). */
export function buildProjects(input: {
  readonly projects: readonly SalaProject[];
  readonly tasks: readonly SalaTask[];
  readonly waiting: readonly WaitingItem[];
  readonly events: readonly TaskMark[];
  readonly notes: readonly ProjectMark[];
  readonly now: Date;
}): ProjectSummary[] {
  const last = lastActivityByProject(input);
  const counts = new Map<string, { open: number; agents: number; waiting: number }>();
  const countsOf = (id: string) => {
    let entry = counts.get(id);
    if (entry === undefined) {
      entry = { open: 0, agents: 0, waiting: 0 };
      counts.set(id, entry);
    }
    return entry;
  };

  for (const task of input.tasks) {
    if (task.project_id === null) continue;
    const entry = countsOf(task.project_id);
    if (isOpen(task)) entry.open += 1;
    if (task.status === "in_progress" && task.assignee_type === "ai") entry.agents += 1;
  }
  for (const item of input.waiting) {
    if (item.projectId !== null) countsOf(item.projectId).waiting += 1;
  }

  const rows = input.projects
    .filter((project) => project.status === "active")
    .map((project): ProjectSummary => {
      const entry = counts.get(project.id) ?? { open: 0, agents: 0, waiting: 0 };
      const lastActivityAt = last.get(project.id) ?? null;
      return {
        id: project.id,
        name: project.name,
        open: entry.open,
        waiting: entry.waiting,
        agents: entry.agents,
        lastActivityAt,
        stalled: isStalled(entry.open, lastActivityAt, input.now),
      };
    });

  return sortProjects(rows);
}

/* -------------------------------------------------------------------------- */
/* Links and words                                                            */
/* -------------------------------------------------------------------------- */

/**
 * The list with the task's panel open — the same params the list writes when a row is opened.
 * An unfiled task has no project panel: it lives in the inbox drawer, so its link
 * opens the drawer on it (`?inbox=1&task=`, read by `ShellNav`).
 */
export function taskHref(task: {
  readonly id: string;
  readonly project_id: string | null;
}): string {
  const params = new URLSearchParams({ view: "list" });
  if (task.project_id !== null) params.set("project", task.project_id);
  else params.set(INBOX_PARAM, "1");
  params.set("task", task.id);
  return `/?${params.toString()}`;
}

/** The list with the project's panel open. */
export function projectHref(projectId: string): string {
  return `/?${new URLSearchParams({ view: "list", project: projectId }).toString()}`;
}

/** The id of a request's card on the approvals page, so a link can open on it. */
export function approvalAnchor(approvalId: string): string {
  return `approval-${approvalId}`;
}

/** Where a waiting row goes: an approval is decided on Aprovações, a HITL task in its panel. */
export function waitingHref(item: WaitingItem): string {
  return item.kind === "approval"
    ? `/approvals#${approvalAnchor(item.id)}`
    : taskHref({ id: item.taskId, project_id: item.projectId });
}

/** What "Esperam por mim" holds, by kind: the summary names the two apart. */
export interface WaitingTally {
  readonly approvals: number;
  readonly blocked: number;
}

export function tallyWaiting(items: readonly Pick<WaitingItem, "kind">[]): WaitingTally {
  const approvals = items.filter((item) => item.kind === "approval").length;
  return { approvals, blocked: items.length - approvals };
}

/**
 * The page's one-line description: the date and the counts, in plain words. A block that failed
 * to load gives no count rather than a wrong one. What waits is named by kind, in
 * the words the Approvals page and Analytics use, so "3 approval requests" here is the bar's
 * "Approvals 3" and the blocked tasks are counted apart:
 *
 *   "14 Nov 2026. 3 approval requests and 1 blocked task with no request waiting for you, 5 tasks
 *   for you." "With no request": a blocked task that has asked is already one of the
 *   requests, and Analytics' count of blocked tasks holds both kinds.
 */
export function salaSummary(now: Date, waiting: WaitingTally | null, mine: number | null): string {
  const parts: string[] = [];
  if (waiting !== null) {
    const { approvals, blocked } = waiting;
    const asked =
      approvals === 1
        ? tr("1 approval request")
        : tr("{count} approval requests", { count: approvals });
    const stuck =
      blocked === 1
        ? tr("1 blocked task with no request")
        : tr("{count} blocked tasks with no request", { count: blocked });
    if (approvals === 0 && blocked === 0) parts.push(tr("Nothing waiting for you"));
    else {
      const what =
        approvals > 0 && blocked > 0
          ? tr("{asked} and {stuck}", { asked, stuck })
          : approvals > 0
            ? asked
            : stuck;
      parts.push(tr("{what} waiting for you", { what }));
    }
  }
  if (mine !== null) {
    const phrase =
      mine === 0
        ? tr("no tasks for you")
        : mine === 1
          ? tr("1 task for you")
          : tr("{count} tasks for you", { count: mine });
    parts.push(
      parts.length === 0 ? phrase.charAt(0).toLocaleUpperCase(langTag()) + phrase.slice(1) : phrase,
    );
  }
  const date = formatDate(now);
  return parts.length === 0 ? `${date}.` : `${date}. ${parts.join(", ")}.`;
}
