/**
 * Mandates (ADR-0021 D1/D3/D7, docs/01 §9.14.1).
 *
 * A mandate is the owner's grant to one agent: an explicit project list (empty = none, never "all"),
 * capabilities from the fixed catalogue, models, budgets, a meter and an expiry. Every torrelume key an
 * agent holds is minted from one (`mint_mandate_key`) and dies with it.
 *
 * The rules here mirror the database (`20261111000039_mandates.sql`), which enforces them anyway:
 * these schemas exist so the Sentinela page can say what is wrong before it writes.
 */
import { z } from "zod";

import { API_KEY_PREFIX_LENGTH, isApiKeyFormat } from "@/lib/crypto/key-format";
import { Constants, type Enums } from "@/lib/db/types";

import { isoDatetimeSchema, uuidSchema } from "./common";
import {
  MANDATE_MAX_MODELS,
  MANDATE_MAX_PROJECTS,
  MANDATE_MAX_TTL_DAYS,
  MANDATE_REASON_MAX,
} from "./workspace-limits";

const dbEnums = Constants.public.Enums;

/** ADR-0021 D3, the whole catalogue. Deciding approvals or touching mandates/keys is never one. */
export const mandateCapabilitySchema = z.enum(dbEnums.mandate_capability);
export const mandateStatusSchema = z.enum(dbEnums.mandate_status);
export const mandateRoleSchema = z.enum(dbEnums.mandate_role);
/** ADR-0021 D2b: `api` is money through the gateway, `subscription` is the Claude plan's windows. */
export const usageMeterSchema = z.enum(dbEnums.usage_meter);

export type MandateCapability = Enums<"mandate_capability">;
export type MandateStatus = Enums<"mandate_status">;
export type MandateRole = Enums<"mandate_role">;
export type UsageMeter = Enums<"usage_meter">;

/**
 * Limits shared with the database checks. They live in `./workspace-limits` (no dependency, so the
 * browser can import them without this module's Node `crypto`) and are re-exported here.
 */
export {
  MANDATE_MAX_MODELS,
  MANDATE_MAX_PROJECTS,
  MANDATE_MAX_TTL_DAYS,
  MANDATE_REASON_MAX,
  defaultMandateTtlDays,
  maxMandateExpiry,
  splitPricedModels,
} from "./workspace-limits";

/** A model id as gateways name them: `deepseek-flash`, `google/gemini-3.1-flash-lite`. */
export const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,119}$/;
export const modelIdSchema = z.string().regex(MODEL_ID_RE, "Not a model id");

/** € with at most 4 decimals, as `numeric(12,4)` stores it. Null = no cap at that grain. */
const eurBudgetSchema = z.number().min(0).max(99_999_999).nullable();
const tokensPerMinuteSchema = z.number().int().positive().max(2_147_483_647).nullable();

interface BudgetShape {
  meter: UsageMeter;
  allowed_models: readonly string[];
  eur_per_run: number | null;
  eur_per_day: number | null;
  eur_per_month: number | null;
}

/**
 * The cross-field checks the database enforces on mandates and templates. An API grant lists its
 * models explicitly: the gateway prices calls from a committed sheet, so an unlisted
 * model would cost €0. Mandates (not templates) on the API meter also need a day or month cap.
 */
function checkBudgets(value: BudgetShape, ctx: z.RefinementCtx, isMandate: boolean): void {
  const { eur_per_run: run, eur_per_day: day, eur_per_month: month } = value;
  if (run !== null && day !== null && run > day) {
    ctx.addIssue({
      code: "custom",
      path: ["eur_per_run"],
      message: "Per run cannot exceed per day",
    });
  }
  if (day !== null && month !== null && day > month) {
    ctx.addIssue({
      code: "custom",
      path: ["eur_per_day"],
      message: "Per day cannot exceed per month",
    });
  }
  if (run !== null && month !== null && run > month) {
    ctx.addIssue({
      code: "custom",
      path: ["eur_per_run"],
      message: "Per run cannot exceed per month",
    });
  }
  if (value.meter === "subscription" && (run !== null || day !== null || month !== null)) {
    ctx.addIssue({
      code: "custom",
      path: ["meter"],
      message: "The subscription meter carries no € budget",
    });
  }
  if (value.meter === "api" && value.allowed_models.length === 0) {
    ctx.addIssue({
      code: "custom",
      path: ["allowed_models"],
      message: "The API meter needs an explicit model list",
    });
  }
  if (isMandate && value.meter === "api" && day === null && month === null) {
    ctx.addIssue({
      code: "custom",
      path: ["eur_per_month"],
      message: "An API mandate needs a day or month cap",
    });
  }
}

const uniqueArray = <T extends z.ZodType>(item: T, max: number) =>
  z
    .array(item)
    .max(max)
    .refine((items) => new Set(items).size === items.length, "Duplicates are not allowed");

/* ------------------------------------------------------------------------- */
/* Rows                                                                      */
/* ------------------------------------------------------------------------- */

/** A `mandates` row as PostgREST returns it. */
export const mandateSchema = z.object({
  id: uuidSchema,
  agent_id: uuidSchema,
  role: mandateRoleSchema.nullable(),
  project_ids: z.array(uuidSchema).max(MANDATE_MAX_PROJECTS),
  capabilities: z.array(mandateCapabilitySchema),
  allowed_models: z.array(modelIdSchema).max(MANDATE_MAX_MODELS),
  eur_per_run: eurBudgetSchema,
  eur_per_day: eurBudgetSchema,
  eur_per_month: eurBudgetSchema,
  tokens_per_minute: tokensPerMinuteSchema,
  meter: usageMeterSchema,
  expires_at: isoDatetimeSchema,
  status: mandateStatusSchema,
  paused_reason: z.string().min(1).max(MANDATE_REASON_MAX).nullable(),
  status_changed_at: isoDatetimeSchema.nullable(),
  /** The LLM gateway's virtual-key id for this mandate: an id, never the secret. */
  gateway_key_id: z.string().min(1).max(200).regex(/^\S+$/).nullable(),
  created_by: uuidSchema.nullable(),
  created_at: isoDatetimeSchema,
  updated_at: isoDatetimeSchema,
});
export type Mandate = z.infer<typeof mandateSchema>;

/** A `mandate_templates` row: defaults per role. Never carries projects. */
export const mandateTemplateSchema = z
  .object({
    role: mandateRoleSchema,
    label: z.string().min(1).max(80),
    description: z.string().max(1000),
    capabilities: z.array(mandateCapabilitySchema),
    allowed_models: z.array(modelIdSchema).max(MANDATE_MAX_MODELS),
    eur_per_run: eurBudgetSchema,
    eur_per_day: eurBudgetSchema,
    eur_per_month: eurBudgetSchema,
    tokens_per_minute: tokensPerMinuteSchema,
    meter: usageMeterSchema,
    updated_at: isoDatetimeSchema,
  })
  .superRefine((value, ctx) => checkBudgets(value, ctx, false));
export type MandateTemplate = z.infer<typeof mandateTemplateSchema>;

/* ------------------------------------------------------------------------- */
/* Writes                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * What the admin session inserts. `expires_at` omitted = the role default (30 / 90 days, set by the
 * database). The upper bound (366 days after creation) is checked against `now`.
 */
export const mandateInputSchema = z
  .object({
    agent_id: uuidSchema,
    role: mandateRoleSchema.nullable().default(null),
    project_ids: uniqueArray(uuidSchema, MANDATE_MAX_PROJECTS),
    capabilities: uniqueArray(mandateCapabilitySchema, dbEnums.mandate_capability.length),
    allowed_models: uniqueArray(modelIdSchema, MANDATE_MAX_MODELS),
    eur_per_run: eurBudgetSchema.default(null),
    eur_per_day: eurBudgetSchema.default(null),
    eur_per_month: eurBudgetSchema.default(null),
    tokens_per_minute: tokensPerMinuteSchema.default(null),
    meter: usageMeterSchema.default("api"),
    expires_at: isoDatetimeSchema.optional(),
  })
  .superRefine((value, ctx) => {
    checkBudgets(value, ctx, true);
    if (value.expires_at !== undefined) {
      const expires = Date.parse(value.expires_at);
      const now = Date.now();
      if (expires <= now) {
        ctx.addIssue({ code: "custom", path: ["expires_at"], message: "Must be in the future" });
      } else if (expires > now + MANDATE_MAX_TTL_DAYS * 86_400_000) {
        ctx.addIssue({
          code: "custom",
          path: ["expires_at"],
          message: `At most ${MANDATE_MAX_TTL_DAYS} days`,
        });
      }
    }
  });
export type MandateInput = z.input<typeof mandateInputSchema>;
export type MandateInsert = z.output<typeof mandateInputSchema>;

/**
 * "A mandate from a template in two clicks": the template's capabilities, models, budgets
 * and meter, plus the agent and the projects the owner picks. The projects always come from him.
 */
export function mandateFromTemplate(
  template: Pick<
    MandateTemplate,
    | "role"
    | "capabilities"
    | "allowed_models"
    | "eur_per_run"
    | "eur_per_day"
    | "eur_per_month"
    | "tokens_per_minute"
    | "meter"
  >,
  choice: {
    agent_id: string;
    project_ids: readonly string[];
    expires_at?: string;
    /**
     * The models the owner kept: on the API meter only the ones the gateway prices
     * (`gateway_priced_models`), so the template's list is a default, not the final word.
     */
    allowed_models?: readonly string[];
  },
): MandateInsert {
  return mandateInputSchema.parse({
    agent_id: choice.agent_id,
    role: template.role,
    project_ids: [...new Set(choice.project_ids)],
    capabilities: [...new Set(template.capabilities)],
    allowed_models: [...new Set(choice.allowed_models ?? template.allowed_models)],
    eur_per_run: template.eur_per_run,
    eur_per_day: template.eur_per_day,
    eur_per_month: template.eur_per_month,
    tokens_per_minute: template.tokens_per_minute,
    meter: template.meter,
    ...(choice.expires_at === undefined ? {} : { expires_at: choice.expires_at }),
  });
}

/** Pausing (the owner or the sentinel) always says why. */
export const mandateReasonSchema = z.string().trim().min(1).max(MANDATE_REASON_MAX);

/* ------------------------------------------------------------------------- */
/* RPC results                                                               */
/* ------------------------------------------------------------------------- */

/** `mint_mandate_key(mandate, name?)`: the plaintext exists only in this response. */
export const mintMandateKeyResultSchema = z.object({
  id: uuidSchema,
  key: z.string().refine(isApiKeyFormat, "Not a gsk_ key"),
  prefix: z.string().length(API_KEY_PREFIX_LENGTH),
  name: z.string().min(1).max(100),
  mandate_id: uuidSchema,
  agent_id: uuidSchema,
  expires_at: isoDatetimeSchema,
});
export type MintMandateKeyResult = z.infer<typeof mintMandateKeyResultSchema>;

/**
 * `mandate_rotate_key(mandate, name?)` (migration 081, "Nova chave"): mint_mandate_key's result plus
 * the mandate's previous keys it revoked in the same transaction.
 */
export const mandateRotateKeyResultSchema = mintMandateKeyResultSchema.extend({
  revoked: z.number().int().min(0),
  revoked_key_ids: z.array(uuidSchema),
});
export type MandateRotateKeyResult = z.infer<typeof mandateRotateKeyResultSchema>;

/** `sentinel_pause_mandate` / `sentinel_revoke_mandate`. */
export const sentinelLeverResultSchema = z.object({
  changed: z.boolean(),
  mandate_id: uuidSchema,
  status: mandateStatusSchema.nullable(),
});
export type SentinelLeverResult = z.infer<typeof sentinelLeverResultSchema>;

/** Why `mandate_authorize` (and so every mandate-checked RPC) says no. */
export const mandateRefusalReasonValues = [
  "unknown_key",
  "key_revoked",
  // A key "Parar tudo" suspended, until the owner resumes it.
  "key_suspended",
  "no_mandate",
  "mandate_paused",
  "mandate_revoked",
  "mandate_expired",
  "agent_inactive",
  "capability_missing",
  "project_not_in_mandate",
] as const;
export const mandateRefusalReasonSchema = z.enum(mandateRefusalReasonValues);
export type MandateRefusalReason = z.infer<typeof mandateRefusalReasonSchema>;

/* ------------------------------------------------------------------------- */
/* The Sentinela page                                                        */
/* ------------------------------------------------------------------------- */

/** A `gateway_priced_models` row (migration 070): what the gateway bills, € per million tokens. */
export const pricedModelSchema = z.object({
  model: modelIdSchema,
  provider: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/),
  eur_in_per_mtok: z.number().min(0),
  eur_out_per_mtok: z.number().min(0),
  updated_at: isoDatetimeSchema,
});
export type PricedModel = z.infer<typeof pricedModelSchema>;

/** `mandate_resume(mandate, note?)` (migration 071): refusals are returned and audited. */
export const mandateResumeRefusalSchema = z.enum([
  "not_found",
  "mandate_revoked",
  "mandate_expired",
  "agent_inactive",
  "invalid_note",
]);
export type MandateResumeRefusal = z.infer<typeof mandateResumeRefusalSchema>;

export const mandateResumeResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    changed: z.boolean(),
    mandate_id: uuidSchema,
    status: mandateStatusSchema,
    meter: usageMeterSchema,
    gateway_key_id: z.string().min(1).max(200).nullable(),
    expires_at: isoDatetimeSchema,
    paused_reason_was: z.string().nullable().optional(),
  }),
  z.object({
    ok: z.literal(false),
    reason: mandateResumeRefusalSchema,
    mandate_id: uuidSchema.nullable(),
  }),
]);
export type MandateResumeResult = z.infer<typeof mandateResumeResultSchema>;

/* ------------------------------------------------------------------------- */
/* "Editar orçamento"                                                        */
/* ------------------------------------------------------------------------- */

/** The highest € cap `mandate_set_budget` (086) accepts, as `eurBudgetSchema` (numeric(12,4)). */
export const MANDATE_EUR_BUDGET_MAX = 99_999_999;

/** True when a € figure has at most 4 decimals (`numeric(12,4)`; 086 refuses more). */
export function hasAtMostFourDecimals(value: number): boolean {
  if (!Number.isFinite(value)) return false;
  const scaled = value * 10_000;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

/** `mandate_set_budget(mandate, € day, € month, tokens/min, note?)` (086): returned refusals. */
export const mandateSetBudgetRefusalSchema = z.enum([
  "not_found",
  "not_api_meter",
  "mandate_revoked",
  "mandate_expired",
  "invalid_budget",
  "budget_missing",
  "budget_order",
  "invalid_tokens_per_minute",
  "invalid_note",
]);
export type MandateSetBudgetRefusal = z.infer<typeof mandateSetBudgetRefusalSchema>;

/** The three figures as the database stores them (numeric arrives as a JSON number). */
const mandateBudgetFiguresSchema = z.object({
  eur_per_day: z.number().min(0).nullable(),
  eur_per_month: z.number().min(0).nullable(),
  tokens_per_minute: z.number().int().positive().nullable(),
});
export type MandateBudgetFigures = z.infer<typeof mandateBudgetFiguresSchema>;

export const mandateSetBudgetResultSchema = z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    changed: z.boolean(),
    mandate_id: uuidSchema,
    agent_id: uuidSchema,
    status: mandateStatusSchema,
    meter: usageMeterSchema,
    gateway_key_id: z.string().min(1).max(200).nullable(),
    eur_per_run: z.number().min(0).nullable(),
    old: mandateBudgetFiguresSchema,
    new: mandateBudgetFiguresSchema,
  }),
  z.object({
    ok: z.literal(false),
    reason: mandateSetBudgetRefusalSchema,
    mandate_id: uuidSchema.nullable(),
  }),
]);
export type MandateSetBudgetResult = z.infer<typeof mandateSetBudgetResultSchema>;
