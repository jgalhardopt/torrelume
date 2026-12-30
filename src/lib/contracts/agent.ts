/**
 * Agent API — docs/02 §4. Consumed by Hermes workers (`hermes:<profile>`) and
 * Atlas. Read routes need scope `agent:read`, write routes `agent:act`.
 */
import { z } from "zod";

import {
  approvalDecisionSchema,
  atlasVerdictSchema,
  isoDatetimeSchema,
  jsonSchema,
  taskPrioritySchema,
  taskStatusSchema,
  uuidSchema,
  writableTaskStatusSchema,
} from "./common";
import { NOTE_BODY_MAX, noteCategorySchema } from "./share";

/* --------------------------------- shared -------------------------------- */

export const projectRefSchema = z.object({
  id: uuidSchema,
  slug: z.string(),
  name: z.string(),
});
export type ProjectRef = z.infer<typeof projectRefSchema>;

export const taskSummarySchema = z.object({
  id: uuidSchema,
  title: z.string(),
  status: taskStatusSchema,
  priority: taskPrioritySchema,
  is_ai_blocker: z.boolean(),
  deadline_at: isoDatetimeSchema.nullable(),
  /** agents.slug, or null when unassigned */
  assignee: z.string().nullable(),
  project: projectRefSchema.nullable(),
  external_ref: z.string().nullable(),
  /** Somebody other than the owner wrote what the task says, or assigned it (ADR-0032 D7). */
  colleague_text: z.boolean(),
  updated_at: isoDatetimeSchema,
});
export type TaskSummary = z.infer<typeof taskSummarySchema>;

export const taskEventSchema = z.object({
  id: z.number().int(),
  task_id: uuidSchema,
  type: z.string(),
  actor: z.string(),
  payload: jsonSchema,
  created_at: isoDatetimeSchema,
});
export type TaskEvent = z.infer<typeof taskEventSchema>;

export const approvalSchema = z.object({
  id: uuidSchema,
  task_id: uuidSchema,
  question: z.string(),
  options: z.array(z.string()),
  decision: approvalDecisionSchema,
  answer_md: z.string().nullable(),
  created_at: isoDatetimeSchema,
});
export type Approval = z.infer<typeof approvalSchema>;

/* -------------------------- GET /api/agent/briefing ----------------------- */

export const briefingResponseSchema = z.object({
  generated_at: isoDatetimeSchema,
  /** Open HITL approvals waiting on the owner. */
  approvals: z.array(
    approvalSchema.extend({
      task: taskSummarySchema,
    }),
  ),
  urgent_tasks: z.array(taskSummarySchema),
  /** Open tasks with a deadline inside 48 h. */
  due_soon: z.array(taskSummarySchema),
  /** `notify` verdicts recorded since the previous briefing. */
  notifications: z.array(
    z.object({
      decision_id: uuidSchema,
      task_id: uuidSchema,
      verdict: atlasVerdictSchema,
      summary: z.string(),
      action: z.string().nullable(),
      /** Both were made from a task that carries a colleague's words (ADR-0032 D7). */
      colleague_text: z.boolean().default(false),
      created_at: isoDatetimeSchema,
    }),
  ),
  /** Pending (not done/cancelled) task counts per project. */
  projects: z.array(
    projectRefSchema.extend({
      pending: z.number().int().nonnegative(),
      hitl: z.number().int().nonnegative(),
    }),
  ),
});
export type BriefingResponse = z.infer<typeof briefingResponseSchema>;

/* --------------------------- GET /api/agent/tasks ------------------------- */

const booleanFlagSchema = z
  .union([z.literal("1"), z.literal("0"), z.literal("true"), z.literal("false")])
  .transform((value) => value === "1" || value === "true");

export const agentTaskListQuerySchema = z.object({
  status: taskStatusSchema.optional(),
  /** project slug or uuid */
  project: z.string().optional(),
  /** agents.slug */
  assignee: z.string().optional(),
  hitl: booleanFlagSchema.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type AgentTaskListQuery = z.infer<typeof agentTaskListQuerySchema>;
export type AgentTaskListQueryInput = z.input<typeof agentTaskListQuerySchema>;

/** Sorted HITL > priority > deadline. */
export const agentTaskListResponseSchema = z.object({
  tasks: z.array(taskSummarySchema),
  count: z.number().int().nonnegative(),
});
export type AgentTaskListResponse = z.infer<typeof agentTaskListResponseSchema>;

/* ------------------------- GET /api/agent/tasks/:id ----------------------- */

/** The task as the detail and the PATCH responses both spell it (docs/02 §4 + ADR-0009). */
export const taskDetailSchema = taskSummarySchema.extend({
  description_md: z.string(),
  result_md: z.string().nullable(),
  created_at: isoDatetimeSchema,
});
export type TaskDetail = z.infer<typeof taskDetailSchema>;

export const agentTaskDetailResponseSchema = z.object({
  task: taskDetailSchema,
  project: projectRefSchema
    .extend({
      context_md: z.string(),
      goals_md: z.string(),
    })
    .nullable(),
  subtasks: z.array(taskSummarySchema),
  /** Last 20 events, newest first. */
  events: z.array(taskEventSchema).max(20),
  pending_approvals: z.array(approvalSchema),
});
export type AgentTaskDetailResponse = z.infer<typeof agentTaskDetailResponseSchema>;

/* ---------------------------- write endpoints ----------------------------- */

/** Decisions an agent may post; `pending` is the initial state, not a decision. */
export const approvalOutcomeSchema = z.enum(["approved", "rejected", "answered"]);
export type ApprovalOutcome = z.infer<typeof approvalOutcomeSchema>;

export const agentApproveRequestSchema = z.object({
  approval_id: uuidSchema,
  decision: approvalOutcomeSchema,
  answer_md: z.string().max(20_000).optional(),
});
export type AgentApproveRequest = z.infer<typeof agentApproveRequestSchema>;

export const agentApproveResponseSchema = z.object({
  task_id: uuidSchema,
  approval_id: uuidSchema,
  decision: approvalDecisionSchema,
  status: taskStatusSchema,
  is_ai_blocker: z.boolean(),
});
export type AgentApproveResponse = z.infer<typeof agentApproveResponseSchema>;

export const agentCommentRequestSchema = z.object({
  note_md: z.string().min(1).max(20_000),
});
export type AgentCommentRequest = z.infer<typeof agentCommentRequestSchema>;

export const agentCommentResponseSchema = z.object({
  task_id: uuidSchema,
  event_id: z.number().int(),
});
export type AgentCommentResponse = z.infer<typeof agentCommentResponseSchema>;

export const agentStatusRequestSchema = z.object({
  status: writableTaskStatusSchema,
});
export type AgentStatusRequest = z.infer<typeof agentStatusRequestSchema>;

export const agentStatusResponseSchema = z.object({
  task_id: uuidSchema,
  status: taskStatusSchema,
});
export type AgentStatusResponse = z.infer<typeof agentStatusResponseSchema>;

export const agentExternalRefRequestSchema = z.object({
  external_ref: z.string().min(1).max(200),
});
export type AgentExternalRefRequest = z.infer<typeof agentExternalRefRequestSchema>;

export const agentExternalRefResponseSchema = z.object({
  task_id: uuidSchema,
  external_ref: z.string(),
});
export type AgentExternalRefResponse = z.infer<typeof agentExternalRefResponseSchema>;

/* -------------------------------------------------------------------------- */
/* The Atlas write surface (ADR-0009, docs/02 §4)                             */
/* -------------------------------------------------------------------------- */

/* ------------------------- GET /api/agent/projects ------------------------ */

/**
 * One non-archived project as Atlas sees it. `status` is `projects.status`
 * (`active` or `paused`; `archived` never reaches the list), and the two counts
 * are the same arithmetic the briefing does per project: `pending_count` is
 * every task not in `done`/`cancelled`, `hitl_count` the subset blocking on a
 * human (`is_ai_blocker`).
 */
export const agentProjectSchema = z.object({
  id: uuidSchema,
  slug: z.string(),
  name: z.string(),
  status: z.string(),
  summary: z.string().nullable(),
  pending_count: z.number().int().nonnegative(),
  hitl_count: z.number().int().nonnegative(),
});
export type AgentProject = z.infer<typeof agentProjectSchema>;

/** Sorted by name — Atlas resolves a spoken project title against this list. */
export const agentProjectListResponseSchema = z.object({
  projects: z.array(agentProjectSchema),
});
export type AgentProjectListResponse = z.infer<typeof agentProjectListResponseSchema>;

/* -------------------- POST /api/agent/projects/:ref/notes ----------------- */

/**
 * A project note written over the Agent API (docs/01 §9.10).
 *
 * The bounds mirror `20260916000024_project_notes.sql`: a non-empty body of at
 * most 20 000 characters and the closed `note_category` enum. `tags` is capped
 * tighter than the guest surface (12 × 40 rather than 32 × 64) because a voice
 * assistant dictating tags has no UI to correct itself with; they are still run
 * through `normaliseTags` on the way in, which trims them to the stored 10 × 32.
 */
export const agentNoteRequestSchema = z.object({
  body_md: z.string().trim().min(1).max(NOTE_BODY_MAX),
  category: noteCategorySchema.default("note"),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  /** File the note under Money (ADR-0032 D5): only a key with `money:read`. */
  money: z.boolean().default(false),
});
export type AgentNoteRequest = z.infer<typeof agentNoteRequestSchema>;
export type AgentNoteRequestInput = z.input<typeof agentNoteRequestSchema>;

export const agentNoteResponseSchema = z.object({
  note_id: uuidSchema,
});
export type AgentNoteResponse = z.infer<typeof agentNoteResponseSchema>;

/* ------------------------ PATCH /api/agent/tasks/:id ---------------------- */

/**
 * The field edits `task.update` (docs/02 §2) does not cover. Every key is
 * optional and at least one is required, so an empty body is a 422 rather than
 * a no-op write.
 *
 * `project` and `assignee` are references, not ids: a slug or uuid for the
 * project (`null` files the task back into the inbox) and an `agents.slug` for
 * the assignee (`null` unassigns it). Resolving them is the server's job —
 * Atlas only ever heard a name.
 */
export const agentTaskPatchRequestSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    description_md: z.string().max(20_000).optional(),
    /** project slug or uuid; `null` → inbox */
    project: z.string().trim().min(1).nullable().optional(),
    /** `agents.slug`; `null` → unassigned */
    assignee: z.string().trim().min(1).nullable().optional(),
    priority: taskPrioritySchema.optional(),
    deadline_at: isoDatetimeSchema.nullable().optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, {
    message: "At least one field is required",
    path: ["_"],
  });
export type AgentTaskPatchRequest = z.infer<typeof agentTaskPatchRequestSchema>;

/** Same `task` shape `GET /api/agent/tasks/:id` returns. */
export const agentTaskPatchResponseSchema = z.object({
  task: taskDetailSchema,
});
export type AgentTaskPatchResponse = z.infer<typeof agentTaskPatchResponseSchema>;

/* ------------------- POST /api/agent/tasks/:id/delegate ------------------- */

export const agentDelegateRequestSchema = z.object({
  /** `agents.slug` of an `ai` agent with a Hermes profile. */
  agent: z.string().trim().min(1).max(64),
  /** Overrides `tasks.description_md` in the brief handed to the worker. */
  instructions_md: z.string().max(20_000).optional(),
});
export type AgentDelegateRequest = z.infer<typeof agentDelegateRequestSchema>;

/**
 * `202` — the hand-off was accepted by Hermes. `external_ref` is the Kanban
 * idempotency key (`torrelume:<task_id>`, docs/02 §6.1); the real Kanban card id
 * lands on the task later, when the script on the Hermes host calls
 * `POST /api/agent/tasks/:id/external-ref`.
 */
export const agentDelegateResponseSchema = z.object({
  external_ref: z.string().min(1),
});
export type AgentDelegateResponse = z.infer<typeof agentDelegateResponseSchema>;

/* --------------------------------- health --------------------------------- */

export const healthCheckSchema = z.object({
  name: z.string(),
  ok: z.boolean(),
  detail: z.string().optional(),
});

/** Unauthenticated liveness probe used by cron jobs and uptime checks. */
export const healthResponseSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  time: isoDatetimeSchema,
  version: z.string().optional(),
  checks: z.array(healthCheckSchema).default([]),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;
