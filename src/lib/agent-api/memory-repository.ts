/**
 * In-memory `AgentRepository` for the unit tests.
 *
 * It models only what Postgres guarantees and the service relies on: filtering,
 * ordering by insertion for equal keys, and the `approvals.decision` state
 * machine. Triggers (updated_at, the status audit row — docs/01 §4) are
 * deliberately *not* simulated; the service must not depend on them.
 */
import { guardExternalRef } from "@/lib/agents/external-ref-guard.memory";
import type { Json } from "@/lib/db/types";

import {
  CLOSED_STATUSES,
  isArchived,
  looksLikeUuid,
  withProjectCounts,
  type AgentRef,
  type AgentRepository,
  type AgentTaskRow,
  type ApprovalRow,
  type AtlasNotification,
  type ProjectNoteInsert,
  type ProjectRow,
  type TaskEventInsert,
  type TaskEventRow,
  type TaskFilter,
  type TaskUpdate,
} from "./repository";

export interface MemoryState {
  agents: AgentRef[];
  projects: ProjectRow[];
  tasks: AgentTaskRow[];
  events: TaskEventRow[];
  approvals: ApprovalRow[];
  notes: MemoryNote[];
  notifications: (AtlasNotification & { notified_at: string | null; channel: string | null })[];
  touchedKeys: { id: string; at: string }[];
  /** Ids of `mail_grants` rows (the approve route must refuse them). */
  mailGrantIds: string[];
}

/** A stored `project_notes` row: the insert plus the id the database would hand back. */
export type MemoryNote = ProjectNoteInsert & { id: string };

export interface MemoryAgentRepository extends AgentRepository {
  state: MemoryState;
}

export interface MemorySeed {
  agents?: Partial<AgentRef>[];
  projects?: Partial<ProjectRow>[];
  tasks?: Partial<AgentTaskRow>[];
  events?: Partial<TaskEventRow>[];
  approvals?: Partial<ApprovalRow>[];
  notifications?: Partial<AtlasNotification & { notified_at: string | null }>[];
  mailGrantIds?: string[];
}

const EPOCH = "2026-09-16T08:00:00.000Z";

let counter = 0;
/** Deterministic, uuid-shaped ids so `z.uuid()` response checks pass in tests. */
function newUuid(): string {
  counter += 1;
  return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
}

export function makeAgentTask(overrides: Partial<AgentTaskRow> = {}): AgentTaskRow {
  return {
    id: newUuid(),
    project_id: null,
    parent_task_id: null,
    title: "task",
    description_md: "",
    status: "todo",
    priority: "medium",
    is_ai_blocker: false,
    assignee_type: "unassigned",
    assignee_id: null,
    repo_id: null,
    created_by: null,
    edited_by: null,
    origin: "webhook",
    source: null,
    external_ref: null,
    idempotency_key: null,
    deadline_at: null,
    started_at: null,
    completed_at: null,
    sort_order: 0,
    metadata: {},
    result_md: null,
    archived_at: null,
    deleted_at: null,
    created_at: EPOCH,
    updated_at: EPOCH,
    ...overrides,
  };
}

export function makeProject(overrides: Partial<ProjectRow> = {}): ProjectRow {
  const id = overrides.id ?? newUuid();
  return {
    id,
    slug: overrides.slug ?? `project-${id.slice(-4)}`,
    name: "Project",
    summary: null,
    context_md: "",
    goals_md: "",
    status: "active",
    archived_at: null,
    ...overrides,
  };
}

export function makeAgent(overrides: Partial<AgentRef> = {}): AgentRef {
  const id = overrides.id ?? newUuid();
  return {
    id,
    slug: overrides.slug ?? `agent-${id.slice(-4)}`,
    kind: "ai",
    name: overrides.slug ?? "Agent",
    hermes_profile: null,
    created_at: EPOCH,
    ...overrides,
  };
}

export function makeApproval(overrides: Partial<ApprovalRow> = {}): ApprovalRow {
  return {
    id: newUuid(),
    task_id: overrides.task_id ?? newUuid(),
    question: "Posso avançar?",
    options: ["approve", "reject"] as unknown as Json,
    decision: "pending",
    answer_md: null,
    decided_via: null,
    decided_at: null,
    telegram_message_id: null,
    requested_by_key_id: null,
    requested_by_agent_id: null,
    created_at: EPOCH,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<TaskEventRow>, id: number): TaskEventRow {
  return {
    id,
    task_id: overrides.task_id ?? newUuid(),
    type: "comment",
    actor: "seed",
    payload: {},
    created_at: EPOCH,
    ...overrides,
  };
}

function makeNotification(
  overrides: Partial<AtlasNotification & { notified_at: string | null }>,
): AtlasNotification & { notified_at: string | null; channel: string | null } {
  return {
    id: overrides.id ?? newUuid(),
    task_id: overrides.task_id ?? newUuid(),
    verdict: "notify",
    summary: "resumo",
    action: null,
    created_at: EPOCH,
    task: null,
    notified_at: null,
    channel: null,
    ...overrides,
  };
}

const PRIORITY_ORDER = { urgent: 0, high: 1, medium: 2, low: 3 } as const;

/** Mirrors the SQL ordering in `supabase-repository.ts` (HITL > priority > deadline). */
function compareTasks(a: AgentTaskRow, b: AgentTaskRow): number {
  if (a.is_ai_blocker !== b.is_ai_blocker) return a.is_ai_blocker ? -1 : 1;
  const byPriority = PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
  if (byPriority !== 0) return byPriority;
  if (a.deadline_at !== b.deadline_at) {
    if (a.deadline_at === null) return 1;
    if (b.deadline_at === null) return -1;
    return a.deadline_at < b.deadline_at ? -1 : 1;
  }
  return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
}

function isClosed(task: AgentTaskRow): boolean {
  return (CLOSED_STATUSES as readonly string[]).includes(task.status);
}

const isLive = (task: AgentTaskRow): boolean =>
  task.deleted_at === null && task.archived_at === null;

export function createMemoryAgentRepository(seed: MemorySeed = {}): MemoryAgentRepository {
  const state: MemoryState = {
    agents: (seed.agents ?? []).map((agent) => makeAgent(agent)),
    projects: (seed.projects ?? []).map((project) => makeProject(project)),
    tasks: (seed.tasks ?? []).map((task) => makeAgentTask(task)),
    events: (seed.events ?? []).map((event, index) => makeEvent(event, index + 1)),
    approvals: (seed.approvals ?? []).map((approval) => makeApproval(approval)),
    notes: [],
    notifications: (seed.notifications ?? []).map((notification) => makeNotification(notification)),
    touchedKeys: [],
    mailGrantIds: [...(seed.mailGrantIds ?? [])],
  };

  function requireTask(id: string): AgentTaskRow {
    const task = state.tasks.find((candidate) => candidate.id === id);
    if (!task) throw new Error(`memory repository: no task ${id}`);
    return task;
  }

  /** `liveTasks` of the SQL repository: live, and not in an archived project. */
  function onBoard(task: AgentTaskRow): boolean {
    const project = state.projects.find((candidate) => candidate.id === task.project_id);
    return isLive(task) && (project === undefined || !isArchived(project));
  }

  return {
    state,

    async touchApiKey(id, at) {
      state.touchedKeys.push({ id, at });
    },

    async listAgents() {
      return [...state.agents];
    },

    async listProjects() {
      return [...state.projects];
    },

    async listProjectsWithCounts() {
      const pending = (id: string) =>
        state.tasks.filter((task) => task.project_id === id && isLive(task) && !isClosed(task));
      return withProjectCounts(
        state.projects.filter((project) => !isArchived(project)),
        state.projects.map(({ id }) => ({
          project_id: id,
          pending_count: pending(id).length,
          hitl_count: pending(id).filter((task) => task.is_ai_blocker).length,
        })),
      );
    },

    async findProject(ref) {
      const key = looksLikeUuid(ref) ? "id" : "slug";
      return state.projects.find((project) => project[key] === ref) ?? null;
    },

    async findAgentBySlug(slug) {
      return state.agents.find((agent) => agent.slug === slug) ?? null;
    },

    async listTasks(filter: TaskFilter) {
      const matches = state.tasks.filter((task) => {
        if (!onBoard(task)) return false;
        if (filter.status !== undefined ? task.status !== filter.status : isClosed(task)) {
          return false;
        }
        if (filter.projectId !== undefined && task.project_id !== filter.projectId) return false;
        if (
          filter.assigneeId !== undefined &&
          task.assignee_id !== filter.assigneeId &&
          !(filter.assigneeIsOwner && task.assignee_type === "admin")
        ) {
          return false;
        }
        if (filter.hitl !== undefined && task.is_ai_blocker !== filter.hitl) return false;
        return true;
      });
      return [...matches].sort(compareTasks).slice(0, filter.limit);
    },

    async listOpenTasks(limit) {
      return state.tasks
        .filter((task) => onBoard(task) && !isClosed(task))
        .sort(compareTasks)
        .slice(0, limit);
    },

    async listTasksDueBefore(before, limit) {
      return state.tasks
        .filter(
          (task) =>
            onBoard(task) &&
            !isClosed(task) &&
            task.deadline_at !== null &&
            Date.parse(task.deadline_at) <= Date.parse(before),
        )
        .sort((a, b) => Date.parse(a.deadline_at ?? "") - Date.parse(b.deadline_at ?? ""))
        .slice(0, limit);
    },

    async findTaskById(id) {
      return state.tasks.find((task) => task.id === id) ?? null;
    },

    async findTasksByIds(ids) {
      return state.tasks.filter((task) => ids.includes(task.id));
    },

    async findTasksByExternalRef(externalRef, exceptTaskId) {
      return state.tasks.filter(
        (task) =>
          task.external_ref === externalRef && task.id !== exceptTaskId && task.deleted_at === null,
      );
    },

    async listSubtasks(parentTaskId) {
      return state.tasks.filter((task) => task.parent_task_id === parentTaskId && isLive(task));
    },

    async listEvents(taskId, limit) {
      return state.events
        .filter((event) => event.task_id === taskId)
        .sort((a, b) =>
          a.created_at === b.created_at ? b.id - a.id : a.created_at < b.created_at ? 1 : -1,
        )
        .slice(0, limit);
    },

    async listPendingApprovalsForTask(taskId) {
      return state.approvals.filter(
        (approval) => approval.task_id === taskId && approval.decision === "pending",
      );
    },

    async listPendingApprovals() {
      return state.approvals.filter((approval) => approval.decision === "pending");
    },

    async findApproval(id) {
      return state.approvals.find((approval) => approval.id === id) ?? null;
    },

    async isMailGrant(id) {
      return state.mailGrantIds.includes(id);
    },

    async listUndeliveredNotifications() {
      return state.notifications
        .filter(
          (notification) =>
            (notification.verdict === "notify" || notification.channel === "briefing") &&
            notification.notified_at === null,
        )
        .map(({ id, task_id, verdict, summary, action, created_at, task }) => ({
          id,
          task_id,
          verdict,
          summary,
          action,
          created_at,
          task,
        }));
    },

    async updateTask(id, patch: TaskUpdate) {
      const task = requireTask(id);
      if (patch.external_ref != null && patch.external_ref !== task.external_ref) {
        guardExternalRef(state.tasks, { ...task, external_ref: patch.external_ref });
      }
      Object.assign(task, patch);
      return task;
    },

    async decideApproval(input) {
      // ADR-0014 — in-memory mirror of the `decide_approval` RPC. It cannot model a
      // rollback, so it runs the same writes in order; the transactional guarantee is proven
      // against real Postgres (the RPC).
      const approval = state.approvals.find((candidate) => candidate.id === input.approvalId);
      if (!approval || approval.decision !== "pending") return null;

      approval.decision = input.decision;
      approval.answer_md = input.answerMd;
      approval.decided_via = input.decidedVia;
      approval.decided_at = input.decidedAt;

      const task = state.tasks.find((candidate) => candidate.id === approval.task_id);
      if (task !== undefined) {
        task.is_ai_blocker = false;
        task.status = "todo";
      }

      await this.insertEvent({
        task_id: approval.task_id,
        type: "approval.decided",
        actor: input.actor,
        payload: { ...(input.payload as Record<string, unknown>), approval_id: approval.id },
      });

      return {
        taskId: approval.task_id,
        approvalId: approval.id,
        decision: input.decision,
      };
    },

    async insertEvent(row: TaskEventInsert): Promise<{ id: number }> {
      const event: TaskEventRow = {
        id: state.events.length + 1,
        task_id: row.task_id,
        type: row.type,
        actor: row.actor,
        payload: row.payload ?? {},
        created_at: row.created_at ?? EPOCH,
      };
      state.events.push(event);
      return { id: event.id };
    },

    async insertProjectNote(row: ProjectNoteInsert): Promise<{ id: string }> {
      const note: MemoryNote = { ...row, id: newUuid() };
      state.notes.push(note);
      return { id: note.id };
    },

    async markNotificationsDelivered(ids, at, channel) {
      for (const notification of state.notifications) {
        if (ids.includes(notification.id)) {
          notification.notified_at = at;
          notification.channel = channel;
        }
      }
    },
  };
}
