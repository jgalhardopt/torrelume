/**
 * Database rows → the wire shapes frozen in `src/lib/contracts/agent.ts` (docs/02 §4).
 *
 * Pure functions: they take the lookup maps the service already loaded rather
 * than reaching for the repository, so a mapping bug cannot cost a round trip.
 */
import type {
  AgentProject,
  Approval,
  ProjectRef,
  TaskDetail,
  TaskEvent,
  TaskSummary,
} from "@/lib/contracts";
import { ownerAgent } from "@/lib/agents/owner";
import type { Json } from "@/lib/db/types";

import type {
  AgentRef,
  AgentTaskRow,
  ApprovalRow,
  ProjectRow,
  ProjectWithCounts,
  TaskEventRow,
} from "./repository";

export type AgentSlugById = ReadonlyMap<string, string>;
export type ProjectById = ReadonlyMap<string, ProjectRow>;

function agentSlugMap(agents: readonly AgentRef[]): AgentSlugById {
  return new Map(agents.map((agent) => [agent.id, agent.slug]));
}

function projectMap(projects: readonly ProjectRow[]): ProjectById {
  return new Map(projects.map((project) => [project.id, project]));
}

export function toProjectRef(project: ProjectRow): ProjectRef {
  return { id: project.id, slug: project.slug, name: project.name };
}

export interface SummaryContext {
  agents: AgentSlugById;
  projects: ProjectById;
  /** The owner's own row: who an `admin` task is assigned to (`src/lib/agents/owner.ts`). */
  ownerSlug: string | null;
}

export function summaryContextOf(
  agents: readonly AgentRef[],
  projects: readonly ProjectRow[],
): SummaryContext {
  return {
    agents: agentSlugMap(agents),
    projects: projectMap(projects),
    ownerSlug: ownerAgent(agents)?.slug ?? null,
  };
}

export function toTaskSummary(task: AgentTaskRow, context: SummaryContext): TaskSummary {
  const project = task.project_id === null ? null : (context.projects.get(task.project_id) ?? null);
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    is_ai_blocker: task.is_ai_blocker,
    deadline_at: task.deadline_at,
    // docs/02 §4: `agents.slug`, or null when nothing in `agents` is assigned.
    assignee:
      task.assignee_id !== null
        ? (context.agents.get(task.assignee_id) ?? null)
        : task.assignee_type === "admin"
          ? context.ownerSlug
          : null,
    project: project === null ? null : toProjectRef(project),
    external_ref: task.external_ref,
    colleague_text: task.edited_by !== null,
    updated_at: task.updated_at,
  };
}

/**
 * The task shape `GET /api/agent/tasks/:id` and `PATCH /api/agent/tasks/:id` both
 * return (docs/02 §4 + the ADR-0009 addendum): the summary plus the three fields
 * only a single-task read carries.
 */
export function toTaskDetail(task: AgentTaskRow, context: SummaryContext): TaskDetail {
  return {
    ...toTaskSummary(task, context),
    description_md: task.description_md,
    result_md: task.result_md,
    created_at: task.created_at,
  };
}

/** One row of `GET /api/agent/projects` (docs/02 §4 addendum). */
export function toAgentProject(project: ProjectWithCounts): AgentProject {
  return {
    id: project.id,
    slug: project.slug,
    name: project.name,
    status: project.status,
    summary: project.summary,
    pending_count: project.pending_count,
    hitl_count: project.hitl_count,
  };
}

/** `approvals.options` is `jsonb`; the contract promises a string array. */
export function toOptions(options: Json): string[] {
  if (!Array.isArray(options)) return [];
  return options.filter((option): option is string => typeof option === "string");
}

export function toApproval(approval: ApprovalRow): Approval {
  return {
    id: approval.id,
    task_id: approval.task_id,
    question: approval.question,
    options: toOptions(approval.options),
    decision: approval.decision,
    answer_md: approval.answer_md,
    created_at: approval.created_at,
  };
}

export function toTaskEvent(event: TaskEventRow): TaskEvent {
  return {
    id: event.id,
    task_id: event.task_id,
    type: event.type,
    actor: event.actor,
    payload: event.payload,
    created_at: event.created_at,
  };
}
