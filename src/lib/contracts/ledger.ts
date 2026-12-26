/**
 * Usage ledger, audit log and sentinel events (ADR-0021 D2/D2b/D4/D5, docs/01 §9.14.2–4).
 *
 * - `usage_ledger`: one row per model call or meter sample. `api` rows carry € (`cost_eur`), which
 *   is what budgets and the monthly cap sum; `subscription` rows carry tokens and the Claude plan's
 *   5-hour / 7-day window shares, never €. Written only by `record_usage` (gateway, sentinel).
 * - `audit_log`: append-only, every agent call allowed or refused; written by `append_audit` and
 *   the mandate/phase functions. Nobody updates or deletes a row.
 * - `sentinel_events`: what a sentinel rule saw and did; the owner resolves them.
 */
import { z } from "zod";

import { Constants, type Enums } from "@/lib/db/types";

import { isoDatetimeSchema, uuidSchema } from "./common";
import { MODEL_ID_RE, usageMeterSchema } from "./mandate";

const dbEnums = Constants.public.Enums;

export const usageSourceSchema = z.enum(dbEnums.usage_source);
export const usageOutcomeSchema = z.enum(dbEnums.usage_outcome);
export const auditActorKindSchema = z.enum(dbEnums.audit_actor_kind);
export const auditOutcomeSchema = z.enum(dbEnums.audit_outcome);
export const sentinelSeveritySchema = z.enum(dbEnums.sentinel_severity);
export const sentinelActionSchema = z.enum(dbEnums.sentinel_action);

export type UsageSource = Enums<"usage_source">;
export type UsageOutcome = Enums<"usage_outcome">;
export type AuditActorKind = Enums<"audit_actor_kind">;
export type AuditOutcome = Enums<"audit_outcome">;
export type SentinelSeverity = Enums<"sentinel_severity">;
export type SentinelAction = Enums<"sentinel_action">;

/** `provider`: `deepseek`, `openrouter`, `anthropic`, `gemini`. */
export const providerIdSchema = z.string().regex(/^[a-z][a-z0-9_-]{1,39}$/, "Not a provider id");
/** Dotted verb / rule id: `phase.set`, `mandate.key_mint`, `spend.mandate.day_80`. */
export const dottedIdSchema = z
  .string()
  .max(64)
  .regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/, "Not a dotted id");
/** `api_keys.key_prefix`: `gsk_` + 4 characters. */
export const keyPrefixSchema = z.string().regex(/^gsk_[A-Za-z0-9_-]{4}$/, "Not a key prefix");

const percentSchema = z.number().min(0).max(100);
const tokenCountSchema = z.number().int().min(0);
const objectJsonSchema = z.record(z.string(), z.unknown());

/** `metadata` / `detail` cap, in UTF-8 bytes of the jsonb text (`octet_length(x::text)` in SQL). */
export const JSON_OBJECT_MAX_BYTES = 16_384;

const utf8 = new TextEncoder();

/**
 * The byte length of a value as Postgres prints it as jsonb text: `{"k": v, "k2": v2}`, with a space
 * after every `:` and `,`, strings escaped as JSON. Counts what the database check counts, so a value
 * the contract accepts is not refused by the table (é is 2 bytes, not 1 character).
 */
export function jsonbTextByteLength(value: unknown): number {
  if (Array.isArray(value)) {
    const items = value.map((item) => jsonbTextByteLength(item === undefined ? null : item));
    return 2 + items.reduce((sum, n) => sum + n, 0) + Math.max(0, items.length - 1) * 2;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    const body = entries.reduce(
      (sum, [key, item]) =>
        sum + utf8.encode(JSON.stringify(key)).length + 2 + jsonbTextByteLength(item),
      0,
    );
    return 2 + body + Math.max(0, entries.length - 1) * 2;
  }
  return utf8.encode(JSON.stringify(value) ?? "null").length;
}

const cappedObjectSchema = objectJsonSchema.refine(
  (value) => jsonbTextByteLength(value) <= JSON_OBJECT_MAX_BYTES,
  `Over ${JSON_OBJECT_MAX_BYTES} bytes`,
);

/**
 * Which login may write which ledger source (`record_usage` binds the source to session_user).
 * Both logins are set on the roles themselves by the ops script.
 */
export const USAGE_SOURCES_BY_LOGIN = {
  torrelume_gateway: ["gateway"],
  torrelume_sentinel: ["otel", "claude_statusline", "provider_report"],
} as const satisfies Record<string, readonly UsageSource[]>;

/** `record_usage` accepts occurred_at in [now − 35 days, now + 5 minutes]. */
export const USAGE_MAX_AGE_DAYS = 35;
export const USAGE_MAX_AHEAD_MS = 5 * 60_000;

/* ------------------------------------------------------------------------- */
/* usage_ledger                                                              */
/* ------------------------------------------------------------------------- */

interface MeterShape {
  meter: z.infer<typeof usageMeterSchema>;
  cost_eur: number;
  five_hour_pct: number | null;
  seven_day_pct: number | null;
  resets_at: string | null;
}

/** D2b: money only on `api`; window shares only on `subscription` (database checks, same rules). */
function checkMeter(value: MeterShape, ctx: z.RefinementCtx): void {
  if (value.meter === "subscription" && value.cost_eur !== 0) {
    ctx.addIssue({
      code: "custom",
      path: ["cost_eur"],
      message: "The subscription meter carries no €",
    });
  }
  if (
    value.meter === "api" &&
    (value.five_hour_pct !== null || value.seven_day_pct !== null || value.resets_at !== null)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["meter"],
      message: "Window shares belong to the subscription meter",
    });
  }
}

export const usageRowSchema = z
  .object({
    id: z.number().int().positive(),
    occurred_at: isoDatetimeSchema,
    recorded_at: isoDatetimeSchema,
    mandate_id: uuidSchema.nullable(),
    agent_id: uuidSchema.nullable(),
    project_id: uuidSchema.nullable(),
    meter: usageMeterSchema,
    provider: providerIdSchema,
    model: z.string().regex(MODEL_ID_RE).nullable(),
    input_tokens: tokenCountSchema,
    output_tokens: tokenCountSchema,
    cached_tokens: tokenCountSchema,
    cost_eur: z.number().min(0),
    latency_ms: z.number().int().min(0).nullable(),
    outcome: usageOutcomeSchema,
    five_hour_pct: percentSchema.nullable(),
    seven_day_pct: percentSchema.nullable(),
    resets_at: isoDatetimeSchema.nullable(),
    source: usageSourceSchema,
    external_id: z.string().min(1).max(200).nullable(),
  })
  .superRefine(checkMeter);
export type UsageRow = z.infer<typeof usageRowSchema>;

/** Arguments of `record_usage` (the gateway and the sentinel collector validate before calling). */
export const recordUsageInputSchema = z
  .object({
    p_source: usageSourceSchema,
    p_meter: usageMeterSchema,
    p_provider: providerIdSchema,
    p_mandate_id: uuidSchema.optional(),
    p_agent_id: uuidSchema.optional(),
    p_project_id: uuidSchema.optional(),
    p_model: z.string().regex(MODEL_ID_RE).optional(),
    p_input_tokens: tokenCountSchema.default(0),
    p_output_tokens: tokenCountSchema.default(0),
    p_cached_tokens: tokenCountSchema.default(0),
    p_cost_eur: z.number().min(0).max(999_999).default(0),
    p_latency_ms: z.number().int().min(0).optional(),
    p_outcome: usageOutcomeSchema.default("ok"),
    p_five_hour_pct: percentSchema.optional(),
    p_seven_day_pct: percentSchema.optional(),
    p_resets_at: isoDatetimeSchema.optional(),
    p_external_id: z.string().min(1).max(200).optional(),
    p_occurred_at: isoDatetimeSchema.optional(),
  })
  .superRefine((value, ctx) => {
    checkMeter(
      {
        meter: value.p_meter,
        cost_eur: value.p_cost_eur,
        five_hour_pct: value.p_five_hour_pct ?? null,
        seven_day_pct: value.p_seven_day_pct ?? null,
        resets_at: value.p_resets_at ?? null,
      },
      ctx,
    );
    if (value.p_occurred_at !== undefined) {
      const at = Date.parse(value.p_occurred_at);
      const now = Date.now();
      if (at < now - USAGE_MAX_AGE_DAYS * 86_400_000 || at > now + USAGE_MAX_AHEAD_MS) {
        ctx.addIssue({
          code: "custom",
          path: ["p_occurred_at"],
          message: `Must be within the last ${USAGE_MAX_AGE_DAYS} days and at most 5 minutes ahead`,
        });
      }
    }
  });
export type RecordUsageInput = z.input<typeof recordUsageInputSchema>;

export const recordUsageResultSchema = z.object({
  id: z.number().int().positive(),
  duplicate: z.boolean(),
});
export type RecordUsageResult = z.infer<typeof recordUsageResultSchema>;

/** `mandate_spend(mandate, period)`: € on the api meter since the start of the UTC day/month (087). */
export const spendPeriodSchema = z.enum(["day", "month"]);
export type SpendPeriod = z.infer<typeof spendPeriodSchema>;

/* ------------------------------------------------------------------------- */
/* audit_log                                                                 */
/* ------------------------------------------------------------------------- */

export const AUDIT_TEXT_MAX = 500;

export const auditRowSchema = z
  .object({
    id: z.number().int().positive(),
    occurred_at: isoDatetimeSchema,
    actor_kind: auditActorKindSchema,
    actor_key_prefix: keyPrefixSchema.nullable(),
    actor_mandate_id: uuidSchema.nullable(),
    actor_agent_id: uuidSchema.nullable(),
    action: dottedIdSchema,
    resource: z.string().min(1).max(200).nullable(),
    project_id: uuidSchema.nullable(),
    outcome: auditOutcomeSchema,
    reason: z.string().min(1).max(AUDIT_TEXT_MAX).nullable(),
    request_id: z.string().min(1).max(128).nullable(),
    ip: z.string().nullable(),
    metadata: objectJsonSchema,
  })
  .refine((row) => row.outcome === "allowed" || row.reason !== null, {
    path: ["reason"],
    message: "A refusal carries its reason",
  });
export type AuditRow = z.infer<typeof auditRowSchema>;

/** Arguments of `append_audit` (service_role). The sentinel and the gateway write their own rows. */
export const appendAuditInputSchema = z
  .object({
    p_actor_kind: z.enum(["owner", "agent", "system"]),
    p_action: dottedIdSchema,
    p_outcome: auditOutcomeSchema,
    p_actor_key_prefix: keyPrefixSchema.optional(),
    p_actor_mandate_id: uuidSchema.optional(),
    p_actor_agent_id: uuidSchema.optional(),
    p_resource: z.string().min(1).max(200).optional(),
    p_project_id: uuidSchema.optional(),
    p_reason: z.string().min(1).max(AUDIT_TEXT_MAX).optional(),
    p_request_id: z.string().min(1).max(128).optional(),
    p_ip: z.union([z.ipv4(), z.ipv6()]).optional(),
    p_metadata: cappedObjectSchema.default({}),
  })
  .refine((value) => value.p_outcome === "allowed" || value.p_reason !== undefined, {
    path: ["p_reason"],
    message: "A refusal carries its reason",
  });
export type AppendAuditInput = z.input<typeof appendAuditInputSchema>;

/* ------------------------------------------------------------------------- */
/* sentinel_events                                                           */
/* ------------------------------------------------------------------------- */

export const sentinelEventSchema = z.object({
  id: z.number().int().positive(),
  created_at: isoDatetimeSchema,
  rule: dottedIdSchema,
  severity: sentinelSeveritySchema,
  subject_mandate_id: uuidSchema.nullable(),
  subject_agent_id: uuidSchema.nullable(),
  subject_project_id: uuidSchema.nullable(),
  detail: cappedObjectSchema,
  action_taken: sentinelActionSchema,
  notified_at: isoDatetimeSchema.nullable(),
  resolved_at: isoDatetimeSchema.nullable(),
});
export type SentinelEvent = z.infer<typeof sentinelEventSchema>;

/** What the sentinel may insert (it never sets `resolved_at`: that is the owner's). */
export const sentinelEventInsertSchema = sentinelEventSchema
  .pick({
    rule: true,
    severity: true,
    subject_mandate_id: true,
    subject_agent_id: true,
    subject_project_id: true,
    detail: true,
    action_taken: true,
    notified_at: true,
  })
  .partial({
    subject_mandate_id: true,
    subject_agent_id: true,
    subject_project_id: true,
    detail: true,
    action_taken: true,
    notified_at: true,
  })
  .strict();
export type SentinelEventInsert = z.infer<typeof sentinelEventInsertSchema>;

/** `sentinel_event_resolve(event, note?)` (migration 071): the owner marks an event resolved. */
export const sentinelEventResolveResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    changed: z.boolean(),
    event_id: z.number().int().positive(),
    resolved_at: isoDatetimeSchema,
  }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(["not_found", "invalid_note"]),
    event_id: z.number().int().nullable(),
  }),
]);
export type SentinelEventResolveResult = z.infer<typeof sentinelEventResolveResultSchema>;
