/**
 * `POST /api/webhooks/ingest` — docs/02 §2. Scope `ingest`.
 * One envelope, discriminated on `type`.
 */
import { z } from "zod";

import {
  approvalPrioritySchema,
  idempotencyKeySchema,
  isoDatetimeSchema,
  metadataSchema,
  taskPrioritySchema,
  uuidSchema,
  writableTaskStatusSchema,
} from "./common";

export const ingestTaskCreateSchema = z.object({
  type: z.literal("task.create"),
  idempotency_key: idempotencyKeySchema.optional(),
  task: z.object({
    title: z.string().min(1).max(200),
    description_md: z.string().max(20_000).default(""),
    /** slug or uuid; omitted → inbox */
    project: z.string().optional(),
    parent_task_id: uuidSchema.optional(),
    priority: taskPrioritySchema.default("medium"),
    is_ai_blocker: z.boolean().default(false),
    /** agents.slug */
    assignee: z.string().optional(),
    deadline_at: isoDatetimeSchema.optional(),
    external_ref: z.string().max(200).optional(),
    metadata: metadataSchema.default({}),
  }),
});

export const ingestTaskUpdateSchema = z.object({
  type: z.literal("task.update"),
  // ADR-0012 — optional, same rule as `task.create`: a retried delivery is a replay.
  idempotency_key: idempotencyKeySchema.optional(),
  /** one of task_id | external_ref is required */
  task_id: uuidSchema.optional(),
  external_ref: z.string().optional(),
  patch: z.object({
    status: writableTaskStatusSchema.optional(),
    priority: taskPrioritySchema.optional(),
    /** appended as a comment event */
    progress_note_md: z.string().max(20_000).optional(),
    result_md: z.string().max(50_000).optional(),
    deadline_at: isoDatetimeSchema.nullable().optional(),
  }),
});

/** Creates a HITL task (`is_ai_blocker`) plus an `approvals` row. */
export const ingestApprovalRequestSchema = z.object({
  type: z.literal("approval.request"),
  idempotency_key: idempotencyKeySchema.optional(),
  /** the agent's task that is blocked */
  task_id: uuidSchema.optional(),
  external_ref: z.string().optional(),
  question: z.string().min(1).max(4000),
  options: z.array(z.string().min(1).max(60)).min(1).max(6).default(["approve", "reject"]),
  context_md: z.string().max(20_000).default(""),
  priority: approvalPrioritySchema.default("high"),
  deadline_at: isoDatetimeSchema.optional(),
});

/** Comment only. */
export const ingestNoteSchema = z.object({
  type: z.literal("note"),
  // ADR-0012 — optional; a retried delivery is a replay rather than a duplicate comment.
  idempotency_key: idempotencyKeySchema.optional(),
  task_id: uuidSchema.optional(),
  external_ref: z.string().optional(),
  note_md: z.string().min(1).max(20_000),
});

export const ingestEnvelopeSchema = z.discriminatedUnion("type", [
  ingestTaskCreateSchema,
  ingestTaskUpdateSchema,
  ingestApprovalRequestSchema,
  ingestNoteSchema,
]);

export type IngestEnvelope = z.infer<typeof ingestEnvelopeSchema>;
export type IngestEnvelopeInput = z.input<typeof ingestEnvelopeSchema>;
export type IngestTaskCreate = z.infer<typeof ingestTaskCreateSchema>;
export type IngestTaskUpdate = z.infer<typeof ingestTaskUpdateSchema>;
export type IngestApprovalRequest = z.infer<typeof ingestApprovalRequestSchema>;
export type IngestNote = z.infer<typeof ingestNoteSchema>;

/**
 * A target reference is required on every non-create envelope: at least one of
 * `task_id` or `external_ref` (docs/02 §2). Kept as a separate refinement so the
 * discriminated union above stays usable for per-type parsing.
 */
export function hasIngestTarget(
  envelope: Pick<IngestTaskUpdate, "task_id" | "external_ref">,
): boolean {
  return Boolean(envelope.task_id ?? envelope.external_ref);
}

/* ------------------------------- responses -------------------------------- */

/** 201 — `task.create` / `approval.request`. */
export const ingestCreatedResponseSchema = z.object({
  task_id: uuidSchema,
  approval_id: uuidSchema.optional(),
});

/** 200 — `task.update` / `note`. */
export const ingestUpdatedResponseSchema = z.object({
  task_id: uuidSchema,
});

/** 200 — identical body already seen under the same `idempotency_key`. */
export const ingestReplayedResponseSchema = z.object({
  task_id: uuidSchema,
  approval_id: uuidSchema.optional(),
  replayed: z.literal(true),
});

export const ingestResponseSchema = z.union([
  ingestReplayedResponseSchema,
  ingestCreatedResponseSchema,
  ingestUpdatedResponseSchema,
]);

export type IngestCreatedResponse = z.infer<typeof ingestCreatedResponseSchema>;
export type IngestUpdatedResponse = z.infer<typeof ingestUpdatedResponseSchema>;
export type IngestReplayedResponse = z.infer<typeof ingestReplayedResponseSchema>;
export type IngestResponse = z.infer<typeof ingestResponseSchema>;
