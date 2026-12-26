/**
 * Reports and project phase (ADR-0021 D6, docs/01 §9.14.5–6).
 *
 * Reports are versioned markdown (≤ 200 000 chars) torrelume renders itself, so they cannot drift.
 * Phase is `idea → discovery → proposal → build → review → launch → maintain` (+ `paused`) with a one-line
 * "onde estamos / próximo" note; every change leaves a `project_phase_history` row.
 */
import { interpolate } from "@/i18n/core";
import { z } from "zod";

import { Constants, type Enums } from "@/lib/db/types";

import { isoDatetimeSchema, uuidSchema } from "./common";
import { mandateRefusalReasonValues } from "./mandate";
import { PHASE_NOTE_MAX, REPORT_BODY_MAX, REPORT_TITLE_MAX } from "./workspace-limits";

const dbEnums = Constants.public.Enums;

export const projectPhaseSchema = z.enum(dbEnums.project_phase);
export type ProjectPhase = Enums<"project_phase">;

/** The working order and the limits live in `./workspace-limits` (client-safe), re-exported here. */
export {
  PHASE_NOTE_MAX,
  PROJECT_PHASE_FLOW,
  REPORT_BODY_MAX,
  REPORT_TITLE_MAX,
} from "./workspace-limits";

/**
 * The evidence link of a phase change: https, no whitespace, no `<`, `>` or `"` (it is rendered as a
 * link), 12–2048 characters. Same rule as the database (`project_phase_history.evidence_url`,
 * `agent_set_phase`): `^https://[^\s<>"]+$`.
 */
export const EVIDENCE_URL_RE = /^https:\/\/[^\s<>"]+$/;
export const EVIDENCE_URL_MIN = 12;
export const evidenceUrlSchema = z
  .string()
  .min(EVIDENCE_URL_MIN)
  .max(2048)
  .regex(EVIDENCE_URL_RE, "https, without spaces or markup");

/* ------------------------------------------------------------------------- */
/* reports                                                                   */
/* ------------------------------------------------------------------------- */

export const reportAuthorKindSchema = z.enum(["owner", "agent"]);
export type ReportAuthorKind = z.infer<typeof reportAuthorKindSchema>;

export const reportSchema = z
  .object({
    id: uuidSchema,
    series_id: uuidSchema,
    version: z.number().int().min(1),
    project_id: uuidSchema,
    task_id: uuidSchema.nullable(),
    title: z.string().min(1).max(REPORT_TITLE_MAX),
    body_md: z.string().min(1).max(REPORT_BODY_MAX),
    superseded_by: uuidSchema.nullable(),
    author_kind: reportAuthorKindSchema,
    author_agent_id: uuidSchema.nullable(),
    author_mandate_id: uuidSchema.nullable(),
    created_at: isoDatetimeSchema,
  })
  .refine((row) => row.superseded_by !== row.id, {
    path: ["superseded_by"],
    message: "A report cannot supersede itself",
  })
  .refine(
    (row) =>
      row.author_kind === "agent" ||
      (row.author_agent_id === null && row.author_mandate_id === null),
    { path: ["author_agent_id"], message: interpolate("A report by {owner} names no agent") },
  );
export type Report = z.infer<typeof reportSchema>;

/** A new report, or a new version of one (`series_id` + the next `version`). */
export const reportInputSchema = z.object({
  project_id: uuidSchema,
  task_id: uuidSchema.optional(),
  title: z.string().trim().min(1).max(REPORT_TITLE_MAX),
  body_md: z.string().min(1).max(REPORT_BODY_MAX),
  series_id: uuidSchema.optional(),
});
export type ReportInput = z.infer<typeof reportInputSchema>;

/* ------------------------------------------------------------------------- */
/* phase                                                                     */
/* ------------------------------------------------------------------------- */

/** The phase columns on `projects`. */
export const projectPhaseStateSchema = z.object({
  phase: projectPhaseSchema,
  phase_note: z.string().max(PHASE_NOTE_MAX).nullable(),
  phase_updated_at: isoDatetimeSchema.nullable(),
  /** `owner`, `agent:<slug>` or `system` (set by the database, never by the client). */
  phase_updated_by: z.string().min(1).max(96).nullable(),
});
export type ProjectPhaseState = z.infer<typeof projectPhaseStateSchema>;

export const phaseHistorySchema = z.object({
  id: z.number().int().positive(),
  project_id: uuidSchema,
  from_phase: projectPhaseSchema,
  to_phase: projectPhaseSchema,
  note: z.string().max(PHASE_NOTE_MAX).nullable(),
  evidence_url: evidenceUrlSchema.nullable(),
  actor: z.string().min(1).max(96),
  mandate_id: uuidSchema.nullable(),
  changed_at: isoDatetimeSchema,
});
export type PhaseHistory = z.infer<typeof phaseHistorySchema>;

/** What the MCP `phase_set` tool accepts before it calls `agent_set_phase`. */
export const phaseSetInputSchema = z.object({
  project_id: uuidSchema,
  phase: projectPhaseSchema,
  note: z.string().trim().min(1).max(PHASE_NOTE_MAX).optional(),
  evidence_url: evidenceUrlSchema.optional(),
});
export type PhaseSetInput = z.infer<typeof phaseSetInputSchema>;

export const phaseSetRefusalReasonSchema = z.enum([
  ...mandateRefusalReasonValues,
  "invalid_phase",
  "invalid_note",
  "invalid_evidence_url",
  "invalid_request_id",
]);
export type PhaseSetRefusalReason = z.infer<typeof phaseSetRefusalReasonSchema>;

/** `agent_set_phase(...)`: refusals are returned (and audited), not raised. */
export const agentSetPhaseResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    project_id: uuidSchema,
    from: projectPhaseSchema,
    to: projectPhaseSchema,
    changed: z.boolean(),
  }),
  z.object({ ok: z.literal(false), reason: phaseSetRefusalReasonSchema }),
]);
export type AgentSetPhaseResult = z.infer<typeof agentSetPhaseResultSchema>;
