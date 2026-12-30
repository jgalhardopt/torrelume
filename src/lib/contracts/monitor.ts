/**
 * `POST /api/jarvis/monitor` — docs/02 §3. Called by the Supabase Database
 * Webhook (header `X-Torrelume-Secret`), never by an API key.
 */
import { z } from "zod";

import {
  assigneeTypeSchema,
  atlasVerdictSchema,
  isoDatetimeSchema,
  jsonSchema,
  taskOriginSchema,
  taskPrioritySchema,
  taskStatusSchema,
  uuidSchema,
} from "./common";

/**
 * A `tasks` row exactly as Postgres serialises it. Timestamps are plain strings
 * here on purpose: `row_to_json` emits `2026-01-01 09:00:00+00`, which is not
 * ISO-8601 `T`-separated, so validating them as datetimes would reject real
 * webhook deliveries.
 */
export const taskRecordSchema = z.object({
  id: uuidSchema,
  project_id: uuidSchema.nullable(),
  parent_task_id: uuidSchema.nullable(),
  title: z.string(),
  description_md: z.string(),
  status: taskStatusSchema,
  priority: taskPrioritySchema,
  is_ai_blocker: z.boolean(),
  assignee_type: assigneeTypeSchema,
  assignee_id: uuidSchema.nullable(),
  repo_id: uuidSchema.nullable(),
  // Absent from a database without migration 161.
  created_by: uuidSchema.nullable().default(null),
  edited_by: uuidSchema.nullable().default(null),
  origin: taskOriginSchema,
  source: z.string().nullable(),
  external_ref: z.string().nullable(),
  idempotency_key: z.string().nullable(),
  deadline_at: z.string().nullable(),
  started_at: z.string().nullable(),
  completed_at: z.string().nullable(),
  sort_order: z.number(),
  metadata: jsonSchema,
  result_md: z.string().nullable(),
  archived_at: z.string().nullable(),
  deleted_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type TaskRecord = z.infer<typeof taskRecordSchema>;

export const monitorWebhookBodySchema = z.object({
  type: z.enum(["INSERT", "UPDATE"]),
  table: z.literal("tasks"),
  record: taskRecordSchema,
  old_record: taskRecordSchema.nullable().optional(),
});
export type MonitorWebhookBody = z.infer<typeof monitorWebhookBodySchema>;

/**
 * The JSON the triage LLM must return. On a parse failure the route falls back
 * to `notify` (fail-safe, docs/02 §3).
 */
export const atlasVerdictJsonSchema = z.object({
  verdict: atlasVerdictSchema,
  /** <= 200 chars, Portuguese, technical */
  summary: z.string().min(1).max(200),
  /** <= 120 chars */
  action: z.string().max(120),
});
export type AtlasVerdictJson = z.infer<typeof atlasVerdictJsonSchema>;

/** Channel recorded on `atlas_decisions.channel`. */
export const atlasChannelSchema = z.enum(["hermes", "telegram-direct", "briefing"]);
export type AtlasChannel = z.infer<typeof atlasChannelSchema>;

/** Always 200 after validation, so pg_net does not retry into duplicate alerts. */
export const monitorResponseSchema = z.object({
  verdict: atlasVerdictSchema,
  notified: z.boolean(),
  channel: atlasChannelSchema.nullable(),
});
export type MonitorResponse = z.infer<typeof monitorResponseSchema>;

/** Input the route builds for the LLM user message (docs/02 §3). */
export const atlasPromptContextSchema = z.object({
  task: taskRecordSchema,
  project_name: z.string().nullable(),
  origin: taskOriginSchema,
  source: z.string().nullable(),
  /** Local time in the instance's zone. */
  local_time: isoDatetimeSchema,
  quiet_hours: z.boolean(),
});
export type AtlasPromptContext = z.infer<typeof atlasPromptContextSchema>;
