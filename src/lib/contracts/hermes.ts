/**
 * Hermes bridge payloads — docs/02 §6. Sent from torrelume to Hermes webhook routes
 * and signed with HMAC V2 (see `src/lib/crypto/hmac.ts`).
 */
import { tr } from "@/i18n/agents";
import { z } from "zod";

import { isoDatetimeSchema, taskPrioritySchema, urlSchema, uuidSchema } from "./common";

/* ---------------------- §6.1 route `torrelume-kanban` ------------------------- */

export const hermesKanbanActionSchema = z.enum(["create", "unblock", "comment", "cancel"]);
export type HermesKanbanAction = z.infer<typeof hermesKanbanActionSchema>;

export const hermesProjectSchema = z.object({
  slug: z.string(),
  name: z.string(),
  context_md: z.string(),
  goals_md: z.string(),
});
export type HermesProject = z.infer<typeof hermesProjectSchema>;

/**
 * ADR-0017 — the repo a task's worktree is cut from. `null`/omitted means the
 * board's `default_workdir` (the torrelume repo), i.e. the behaviour before a task could name a repo.
 * `name` is redundant with `url` but is what the kanban script keys the clone cache on
 * (`<owner>__<name>`), so it travels rather than being re-parsed on the Hermes host.
 */
export const hermesRepoSchema = z.object({
  url: urlSchema,
  name: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, tr("Invalid repository.")),
});
export type HermesRepo = z.infer<typeof hermesRepoSchema>;

export const hermesCallbackSchema = z.object({
  ingest_url: urlSchema,
});

const kanbanBase = {
  /** torrelume task id, also used as `--idempotency-key` */
  task_id: uuidSchema,
  title: z.string().min(1).max(200).nullish(),
  description_md: z.string().max(20_000).nullish(),
  priority: taskPrioritySchema.nullish(),
  deadline_at: isoDatetimeSchema.nullish(),
  project: hermesProjectSchema.nullish(),
  /** `null`/omitted = the board default workdir (torrelume repo). */
  repo: hermesRepoSchema.nullish(),
  assignee_profile: z.string().nullish(),
  /** Hermes runtime cap, e.g. "2h" */
  max_runtime: z.string().nullish(),
  skills: z.array(z.string()).default(["torrelume"]),
  callback: hermesCallbackSchema,
};

/**
 * Split per action rather than one flat object: every action but `create`
 * needs the Kanban id, and `unblock`/`comment` are meaningless without their
 * text. The wire format is unchanged — the union only rejects payloads the
 * kanban script could not execute.
 */
export const hermesKanbanCreateSchema = z.object({
  ...kanbanBase,
  action: z.literal("create"),
  title: z.string().min(1).max(200),
  description_md: z.string().max(20_000).default(""),
  priority: taskPrioritySchema,
  project: hermesProjectSchema.nullable(),
  repo: hermesRepoSchema.nullable().default(null),
  assignee_profile: z.string().min(1),
  external_ref: z.null().default(null),
});

export const hermesKanbanUnblockSchema = z.object({
  ...kanbanBase,
  action: z.literal("unblock"),
  /** Kanban id */
  external_ref: z.string().min(1),
  /** The owner's answer to the needs_input block */
  answer_md: z.string().min(1).max(20_000),
});

export const hermesKanbanCommentSchema = z.object({
  ...kanbanBase,
  action: z.literal("comment"),
  external_ref: z.string().min(1),
  note_md: z.string().min(1).max(20_000),
});

export const hermesKanbanCancelSchema = z.object({
  ...kanbanBase,
  action: z.literal("cancel"),
  external_ref: z.string().min(1),
  reason: z.string().max(200).default("cancelled from torrelume"),
});

export const hermesKanbanPayloadSchema = z.discriminatedUnion("action", [
  hermesKanbanCreateSchema,
  hermesKanbanUnblockSchema,
  hermesKanbanCommentSchema,
  hermesKanbanCancelSchema,
]);
export type HermesKanbanPayload = z.infer<typeof hermesKanbanPayloadSchema>;
export type HermesKanbanPayloadInput = z.input<typeof hermesKanbanPayloadSchema>;

/* ----------------------- §6.2 route `atlas-alert` ------------------------- */

export const atlasAlertPayloadSchema = z.object({
  task_id: uuidSchema,
  title: z.string().min(1).max(200),
  summary: z.string().min(1).max(200),
  action: z.string().max(120).nullable(),
  priority: taskPrioritySchema,
  is_ai_blocker: z.boolean(),
  /** project name, or null for inbox tasks */
  project: z.string().nullable(),
  deadline_at: isoDatetimeSchema.nullable(),
  url: urlSchema,
});
export type AtlasAlertPayload = z.infer<typeof atlasAlertPayloadSchema>;

/* ------------------------------ responses --------------------------------- */

/**
 * What Hermes answers. A script route replies
 * `{"status":"ignored","reason":"script"}` with no LLM turn; an LLM route
 * replies with its own status.
 */
export const hermesWebhookResponseSchema = z.object({
  status: z.string(),
  reason: z.string().optional(),
});
export type HermesWebhookResponse = z.infer<typeof hermesWebhookResponseSchema>;

/** `[SILENT]` script success is reported by Hermes as this status/reason pair. */
export const HERMES_SCRIPT_IGNORED = {
  status: "ignored",
  reason: "script",
} as const satisfies HermesWebhookResponse;

/** Recorded in `tasks.metadata` when a delegation call fails (docs/02 §6.1). */
export const delegationErrorSchema = z.object({
  delegation_error: z.object({
    at: isoDatetimeSchema,
    action: hermesKanbanActionSchema,
    status: z.number().int().nullable(),
    message: z.string().max(500),
  }),
});
export type DelegationError = z.infer<typeof delegationErrorSchema>;
