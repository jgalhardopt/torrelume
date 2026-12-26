"use server";

/**
 * ADR-0021 D1, D4 — the owner's levers on the Sentinela page: create a mandate from a template
 * (and mint its key, shown once), pause, resume, revoke, extend, a new key, mark an event resolved,
 * and edit an api mandate's budget.
 *
 * "Nova chave" rotates: `mandate_rotate_key` (migration 081) revokes the mandate's
 * live keys and mints one in the same transaction, audited; the old keys stop at once. The panel
 * says so in a confirm step before calling it.
 *
 * Every action, the same four steps as the rest of `src/actions`:
 *   1. `getAdminUser()` — the authoritative gate, server-side, before anything else;
 *   2. Zod on the client's input (the contracts in `src/lib/contracts/mandate.ts` mirror the
 *      database's checks, so a bad request is refused with a sentence before it is sent);
 *   3. the **cookie-backed** client: RLS (`admin_all` on mandates) and the RPCs' own `is_admin()`
 *      decide, and the audit rows name the owner (the mandates trigger, `mint_mandate_key`,
 *      `mandate_resume`, `sentinel_event_resolve`);
 *   4. `revalidatePath('/sentinela')`.
 *
 * The gateway follows the database: pausing or revoking runs the reconciler once at once (it only
 * takes access away; the minute cron repeats it), resuming and extending re-enable / re-date the
 * mandate's gateway key through `src/lib/sentinel/gateway-grant.ts` (best effort, reported, never
 * failing the action — the database is what torrelume access checks).
 *
 * Gateway key on mint. Creating an `api` mandate also creates its LLM-gateway
 * virtual key: insert the mandate → POST the virtual key (exact models, € per day and month,
 * tokens/min, the mandate's expiry) → bind its id (`mandate_bind_gateway_key`, audited) → mint the
 * torrelume key. No gateway configured = refused before the insert. The gateway refuses = the mandate is
 * revoked; the bind fails = the virtual key is deleted and the mandate revoked: never one without the
 * other. "Nova chave", resume and extend repair an active api mandate that has no gateway key yet
 * (create + bind); otherwise they keep their behaviour. The reconciler still never re-enables, and it
 * leaves a key named `m-<mandate uuid>` alone while that mandate is active and not bound yet (the
 * moment between the POST and the bind).
 *
 * "Editar orçamento": `mandate_set_budget` (086, audited) on the owner's
 * session, then the mandate's virtual key gets the same € per day / month and tokens/min
 * (`setVirtualKeyLimits`, the full budgets list). Best effort and reported like resume and extend: a
 * failed PUT keeps the database change, and the reconciler disables the key until the two agree. It
 * never resumes a mandate and never enables a key.
 *
 * A minted key's plaintext and a gateway key's value are returned once to the caller and are never
 * logged, stored or put in an error message here (the module has no logging at all).
 */
import { timeZone } from "@/i18n/config";
import { tr } from "@/i18n/sentinel";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { zonedDateTime } from "@/lib/calendar/time";
import { uuidSchema } from "@/lib/contracts/common";
import { sentinelEventResolveResultSchema } from "@/lib/contracts/ledger";
import {
  hasAtMostFourDecimals,
  MANDATE_EUR_BUDGET_MAX,
  MANDATE_MAX_MODELS,
  MANDATE_MAX_PROJECTS,
  MANDATE_REASON_MAX,
  mandateFromTemplate,
  mandateReasonSchema,
  mandateResumeResultSchema,
  mandateRotateKeyResultSchema,
  mandateRoleSchema,
  mandateSetBudgetResultSchema,
  maxMandateExpiry,
  mintMandateKeyResultSchema,
  modelIdSchema,
  splitPricedModels,
  type MandateResumeRefusal,
  type MandateSetBudgetRefusal,
} from "@/lib/contracts/mandate";
import { DEMO_REFUSED_CODE } from "@/lib/demo/refusal";
import { BifrostError } from "@/lib/sentinel/bifrost";
import { createReconcileDeps } from "@/lib/sentinel/deps";
import {
  gatewayGrantFromEnv,
  runGatewayStep,
  virtualKeySpec,
  type CreatedVirtualKey,
  type GatewayGrant,
  type GatewayStep,
  type PricedProvider,
  type VirtualKeyMandate,
} from "@/lib/sentinel/gateway-grant";
import { runReconcile, type GatewayState } from "@/lib/sentinel/reconcile";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";

import type { ActionError, ActionErrorCode } from "./projects";

const SENTINELA_PATH = "/sentinela";
/** The same test as mint_mandate_key's (migration 082): an id that names a Claude model. */
const CLAUDE_MODEL_RE = /(^|[/.])claude-/i;
const UNAUTHORIZED = tr("Admin session required.");

type Failure = { readonly ok: false; readonly error: ActionError };
const fail = (code: ActionErrorCode, message: string): Failure => ({
  ok: false,
  error: { code, message },
});

/** The key exactly once. The caller shows it, offers a copy, and forgets it. */
export interface MintedKey {
  readonly mandateId: string;
  readonly key: string;
  readonly prefix: string;
  readonly name: string;
  readonly expiresAt: string;
}

/**
 * The mandate's LLM-gateway (Bifrost) virtual key, exactly once: the id is stored on the mandate, the
 * value (`sk-bf-…`) nowhere. The caller shows it next to the torrelume key, offers a copy, and forgets it.
 */
export interface GatewayKey {
  readonly id: string;
  readonly value: string;
}

/** `gatewayKey` is there only when one was created by this call (an api mandate, or a repair). */
export type CreateMandateResult =
  | {
      readonly ok: true;
      readonly mandateId: string;
      readonly minted: MintedKey;
      readonly gatewayKey?: GatewayKey;
    }
  | (Failure & { readonly mandateId?: string; readonly gatewayKey?: GatewayKey });

export type MintKeyResult =
  | {
      readonly ok: true;
      readonly minted: MintedKey;
      /** The mandate's previous keys, revoked by this call ("Nova chave" rotates). */
      readonly revoked: number;
      /** The repair of a missing gateway key; absent when none was needed. */
      readonly gateway?: GatewayStep;
      readonly gatewayKey?: GatewayKey;
    }
  | Failure;

/** The reconciler's immediate pass after a pause/revoke; null when it could not run. */
export type GatewayPass = {
  readonly state: GatewayState;
  readonly disabled: number;
  readonly deleted: number;
} | null;

export type LeverResult =
  { readonly ok: true; readonly changed: boolean; readonly gateway: GatewayPass } | Failure;

export type ResumeResult =
  | {
      readonly ok: true;
      readonly changed: boolean;
      readonly gateway: GatewayStep;
      readonly gatewayKey?: GatewayKey;
    }
  | Failure;

export type ResumeMacResult =
  | {
      readonly ok: true;
      readonly resumed: number;
      readonly refused: number;
      readonly gateway: readonly GatewayStep[];
    }
  | Failure;

export type ExtendResult =
  | {
      readonly ok: true;
      readonly expiresAt: string;
      readonly gateway: GatewayStep;
      readonly gatewayKey?: GatewayKey;
    }
  | Failure;

export type ResolveEventResult = { readonly ok: true; readonly changed: boolean } | Failure;

/** The figures of "Editar orçamento": € (null = no cap at that grain) and tokens per minute. */
export interface MandateBudget {
  readonly eurPerDay: number | null;
  readonly eurPerMonth: number | null;
  readonly tokensPerMinute: number;
}

export type SetBudgetResult =
  | {
      readonly ok: true;
      /** False when the figures were already these (the gateway is synced anyway). */
      readonly changed: boolean;
      /** The mandate's status: a paused one stays paused (resuming is a separate lever). */
      readonly status: "active" | "paused";
      readonly budget: MandateBudget;
      readonly gateway: GatewayStep;
    }
  | Failure;

async function reconcileNow(): Promise<GatewayPass> {
  try {
    const outcome = await runReconcile(createReconcileDeps());
    return { state: outcome.gateway, disabled: outcome.disabled, deleted: outcome.deleted };
  } catch {
    return null;
  }
}

/** A minted key from the RPC's jsonb, or null when it does not look like one. */
function mintedFrom(data: unknown): MintedKey | null {
  const parsed = mintMandateKeyResultSchema.safeParse(data);
  if (!parsed.success) return null;
  return {
    mandateId: parsed.data.mandate_id,
    key: parsed.data.key,
    prefix: parsed.data.prefix,
    name: parsed.data.name,
    expiresAt: parsed.data.expires_at,
  };
}

/** mint_mandate_key's refusals (raised): a sentence, never the database's text verbatim. */
function mintRefusal(message: string | undefined): string {
  // Claude runs on the subscription meter only.
  if (message?.includes("Claude model(s) on the api meter")) {
    return tr("Claude models run only on the subscription: an API mandate cannot use them.");
  }
  if (message?.includes("not priced by the gateway")) {
    return tr(
      "Some models have no price at the gateway: an API mandate can only use models on the price list.",
    );
  }
  if (message?.includes("agent is inactive")) return tr("The agent is inactive.");
  if (
    message?.includes("is paused") ||
    message?.includes("is revoked") ||
    message?.includes("past its expiry") ||
    message?.includes("is expired")
  ) {
    return tr("Only an active, unexpired mandate gets keys.");
  }
  return tr("Could not generate the key.");
}

/* -------------------------------------------------------------------------- */
/* the mandate's gateway key                                                  */
/* -------------------------------------------------------------------------- */

type Supabase = Awaited<ReturnType<typeof createClient>>;

const GATEWAY_MANDATE_COLUMNS =
  "id, status, meter, allowed_models, eur_per_day, eur_per_month, tokens_per_minute, expires_at, gateway_key_id";

const GATEWAY_NOT_CONFIGURED = tr(
  "The LLM gateway is not installed yet: an API mandate needs its gateway key, so it was not created.",
);

/** `mandate_bind_gateway_key` (migration 073). */
const bindResultSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), changed: z.boolean() }),
  z.object({ ok: z.literal(false), reason: z.string().max(64) }),
]);

type Provisioned =
  | { readonly ok: true; readonly key: GatewayKey }
  | {
      readonly ok: false;
      readonly stage: "create" | "bind";
      /** The RPC's refusal (already_bound, gateway_key_in_use, …), or null. */
      readonly reason: string | null;
    };

/** The provider of each model, from the price list; null when it cannot be read. */
async function pricedProviders(
  supabase: Supabase,
  models: readonly string[],
): Promise<PricedProvider[] | null> {
  const { data, error } = await supabase
    .from("gateway_priced_models")
    .select("model, provider")
    .in("model", [...models]);
  if (error !== null) return null;
  return (data ?? []).map((row) => ({ model: row.model, provider: row.provider }));
}

/**
 * POST the key named `m-<mandate uuid>`. A 409 means that name is taken: a key from an earlier
 * attempt that was never bound (no value of it survives anywhere). The new one takes a suffixed name;
 * once it is bound, the reconciler disables the old one as an orphan.
 */
async function createNamedKey(
  grant: GatewayGrant,
  mandate: VirtualKeyMandate,
  priced: readonly PricedProvider[],
): Promise<CreatedVirtualKey> {
  try {
    return await grant.createVirtualKey(virtualKeySpec(mandate, priced));
  } catch (error) {
    if (error instanceof BifrostError && error.kind === "http_error" && error.status === 409) {
      return grant.createVirtualKey(
        virtualKeySpec(mandate, priced, { nameSuffix: Date.now().toString(36) }),
      );
    }
    throw error;
  }
}

/**
 * Creates the mandate's virtual key and binds its id on the owner's session. A key that cannot be bound is
 * deleted again, so it never outlives the attempt (if even the delete fails, the key's value is gone
 * with this call and the reconciler disables it once the mandate is revoked, bound or paused).
 */
async function provisionGatewayKey(
  supabase: Supabase,
  grant: GatewayGrant,
  mandate: VirtualKeyMandate,
  priced: readonly PricedProvider[],
): Promise<Provisioned> {
  let created: CreatedVirtualKey;
  try {
    created = await createNamedKey(grant, mandate, priced);
  } catch {
    return { ok: false, stage: "create", reason: null };
  }
  const { data, error } = await supabase.rpc("mandate_bind_gateway_key", {
    p_mandate_id: mandate.id,
    p_gateway_key_id: created.id,
  });
  const bound = error === null ? bindResultSchema.safeParse(data) : null;
  if (bound?.success && bound.data.ok) {
    return { ok: true, key: { id: created.id, value: created.value } };
  }
  try {
    await grant.deleteVirtualKey(created.id);
  } catch {
    /* see above: the reconciler takes it away */
  }
  return {
    ok: false,
    stage: "bind",
    reason: bound?.success && !bound.data.ok ? bound.data.reason : null,
  };
}

/** Revokes a mandate whose gateway key could not be made (no mandate without its key). */
async function revokeForGateway(
  supabase: Supabase,
  mandateId: string,
  reason: string,
): Promise<boolean> {
  const { data, error } = await supabase
    .from("mandates")
    .update({ status: "revoked", paused_reason: reason })
    .eq("id", mandateId)
    .in("status", ["active", "paused", "expired"])
    .select("id");
  return error === null && (data ?? []).length > 0;
}

function gatewayCreateFailure(stage: "create" | "bind", revoked: boolean): string {
  const what =
    stage === "create"
      ? tr("The LLM gateway did not create the mandate key")
      : tr("The LLM gateway key was not saved on the mandate (and was deleted)");
  return revoked
    ? tr("{what}: the mandate was revoked. Check the gateway heartbeats and try again.", { what })
    : tr("{what}, and the mandate could not be revoked: revoke it in the list.", { what });
}

interface GatewayRepair {
  readonly gateway: GatewayStep;
  readonly gatewayKey?: GatewayKey;
}

/**
 * "Nova chave", resume and extend: an active, unexpired api mandate without a gateway key gets one
 * (create + bind). Anything else needs nothing here. Never throws.
 */
async function repairGatewayKey(supabase: Supabase, mandateId: string): Promise<GatewayRepair> {
  const { data: mandate, error } = await supabase
    .from("mandates")
    .select(GATEWAY_MANDATE_COLUMNS)
    .eq("id", mandateId)
    .maybeSingle();
  if (error !== null || mandate === null) return { gateway: "failed" };
  if (
    mandate.meter !== "api" ||
    mandate.status !== "active" ||
    mandate.gateway_key_id !== null ||
    Date.parse(mandate.expires_at) <= Date.now()
  ) {
    return { gateway: "not_needed" };
  }
  const grant = gatewayGrantFromEnv();
  if (grant === null) return { gateway: "not_configured" };
  const priced = await pricedProviders(supabase, mandate.allowed_models);
  if (priced === null) return { gateway: "failed" };
  const provisioned = await provisionGatewayKey(supabase, grant, mandate, priced);
  if (provisioned.ok) return { gateway: "done", gatewayKey: provisioned.key };
  // Bound meanwhile by another tab: ours was deleted, the mandate has its key.
  return { gateway: provisioned.reason === "already_bound" ? "not_needed" : "failed" };
}

/* -------------------------------------------------------------------------- */
/* create from a template + the key, once                                     */
/* -------------------------------------------------------------------------- */

const createSchema = z.object({
  role: mandateRoleSchema,
  agentId: uuidSchema,
  projectIds: z
    .array(uuidSchema)
    .max(
      MANDATE_MAX_PROJECTS,
      tr("At most {MANDATE_MAX_PROJECTS} projects.", { MANDATE_MAX_PROJECTS }),
    ),
  models: z
    .array(modelIdSchema)
    .max(MANDATE_MAX_MODELS, tr("At most {MANDATE_MAX_MODELS} models.", { MANDATE_MAX_MODELS })),
  /** The last day it works, on the instance's calendar; absent = the template's default. */
  lastDay: z.iso.date().optional(),
});

export async function createMandateFromTemplate(input: {
  role: string;
  agentId: string;
  projectIds: readonly string[];
  models: readonly string[];
  lastDay?: string;
}): Promise<CreateMandateResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = createSchema.safeParse({
    ...input,
    projectIds: [...new Set(input.projectIds)],
    models: [...new Set(input.models)],
  });
  if (!parsed.success) {
    return fail("validation_failed", parsed.error.issues[0]?.message ?? tr("Invalid data."));
  }
  const { role, agentId, projectIds, models, lastDay } = parsed.data;
  const expiresAt =
    lastDay === undefined ? undefined : zonedDateTime(lastDay, "23:59", timeZone()).toISOString();
  if (expiresAt !== undefined) {
    const now = new Date();
    if (Date.parse(expiresAt) <= now.getTime()) {
      return fail("validation_failed", tr("The new expiry must be in the future."));
    }
    if (Date.parse(expiresAt) > maxMandateExpiry(now.toISOString()).getTime()) {
      return fail(
        "validation_failed",
        tr("At most 366 days after the mandate was created (database rule)."),
      );
    }
  }

  const supabase = await createClient();
  const [templateRes, agentRes] = await Promise.all([
    supabase
      .from("mandate_templates")
      .select(
        "role, capabilities, allowed_models, eur_per_run, eur_per_day, eur_per_month, tokens_per_minute, meter",
      )
      .eq("role", role)
      .maybeSingle(),
    supabase.from("agents").select("id, active").eq("id", agentId).maybeSingle(),
  ]);
  if (templateRes.error !== null || agentRes.error !== null) {
    return fail("internal_error", tr("Could not read the template or the agent."));
  }
  const template = templateRes.data;
  if (template === null) return fail("not_found", tr("Mandate template not found."));
  if (agentRes.data === null) return fail("not_found", tr("Agent not found."));
  if (!agentRes.data.active) return fail("validation_failed", tr("The agent is inactive."));

  let allowed = models.length > 0 ? models : template.allowed_models;
  let grant: GatewayGrant | null = null;
  let priced: PricedProvider[] = [];
  if (template.meter === "api") {
    if (allowed.length === 0) {
      return fail("validation_failed", tr("Choose at least one model with a gateway price."));
    }
    // Claude runs on the subscription meter only (mint_mandate_key, 082, refuses it too).
    const claude = allowed.filter((model) => CLAUDE_MODEL_RE.test(model));
    if (claude.length > 0) {
      return fail(
        "validation_failed",
        tr("Claude models run only on the subscription: {value} cannot be in an API mandate.", {
          value: claude.join(", "),
        }),
      );
    }
    // An api mandate is born with its gateway key: no gateway, no mandate (nothing written yet).
    grant = gatewayGrantFromEnv();
    if (grant === null) return fail("validation_failed", GATEWAY_NOT_CONFIGURED);
    const pricedRows = await pricedProviders(supabase, allowed);
    if (pricedRows === null) return fail("internal_error", tr("Could not read the price list."));
    priced = pricedRows;
    const { unpriced } = splitPricedModels(allowed, new Set(pricedRows.map((row) => row.model)));
    if (unpriced.length > 0) {
      return fail(
        "validation_failed",
        tr("No gateway price: {value}. An API mandate only uses priced models.", {
          value: unpriced.join(", "),
        }),
      );
    }
  } else {
    allowed = [...allowed];
  }

  let insert;
  try {
    insert = mandateFromTemplate(template, {
      agent_id: agentId,
      project_ids: projectIds,
      allowed_models: allowed,
      ...(expiresAt === undefined ? {} : { expires_at: expiresAt }),
    });
  } catch {
    return fail("validation_failed", tr("The mandate template is not valid for this request."));
  }

  const { data: created, error: insertError } = await supabase
    .from("mandates")
    .insert(insert)
    .select(GATEWAY_MANDATE_COLUMNS)
    .maybeSingle();
  if (insertError !== null || created === null) {
    return fail(
      "internal_error",
      // The demo says itself what it does not offer: one sentence, not two.
      insertError?.code === DEMO_REFUSED_CODE
        ? insertError.message
        : tr("Could not create the mandate."),
    );
  }

  let gatewayKey: GatewayKey | undefined;
  if (grant !== null) {
    const provisioned = await provisionGatewayKey(supabase, grant, created, priced);
    if (!provisioned.ok) {
      const revoked = await revokeForGateway(
        supabase,
        created.id,
        provisioned.stage === "create"
          ? tr("gateway: key not created")
          : tr("gateway: key not saved on the mandate"),
      );
      revalidatePath(SENTINELA_PATH);
      return {
        ...fail("internal_error", gatewayCreateFailure(provisioned.stage, revoked)),
        mandateId: created.id,
      };
    }
    gatewayKey = provisioned.key;
  }

  const { data: mintData, error: mintError } = await supabase.rpc("mint_mandate_key", {
    p_mandate_id: created.id,
  });
  revalidatePath(SENTINELA_PATH);
  const minted = mintError === null ? mintedFrom(mintData) : null;
  if (minted === null) {
    return {
      ...fail(
        "internal_error",
        tr('Mandate created, but the key was not generated: {message} Use "New key" in the list.', {
          message: mintRefusal(mintError?.message),
        }),
      ),
      mandateId: created.id,
      // The gateway key exists and is bound: its value is shown now or never.
      ...(gatewayKey === undefined ? {} : { gatewayKey }),
    };
  }
  return {
    ok: true,
    mandateId: created.id,
    minted,
    ...(gatewayKey === undefined ? {} : { gatewayKey }),
  };
}

/* -------------------------------------------------------------------------- */
/* a new key for an existing mandate                                          */
/* -------------------------------------------------------------------------- */

/**
 * "Nova chave": a rotation. `mandate_rotate_key` revokes every live key of the mandate and mints one,
 * atomically (a refused mint leaves the old keys working) and audited (`mandate.key_rotate` next to
 * `mandate.key_mint`). The panel asked the owner first ("as chaves anteriores deste mandato deixam de
 * funcionar").
 */
export async function mintKey(mandateId: string): Promise<MintKeyResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(mandateId);
  if (!parsed.success) return fail("validation_failed", tr("Invalid mandate."));

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("mandate_rotate_key", { p_mandate_id: parsed.data });
  if (error !== null) {
    revalidatePath(SENTINELA_PATH);
    // The RPC's refusals are mint_mandate_key's own (it calls it), so the same sentences apply.
    return fail("validation_failed", mintRefusal(error.message));
  }
  const rotated = mandateRotateKeyResultSchema.safeParse(data);
  const minted = rotated.success ? mintedFrom(data) : null;
  if (!rotated.success || minted === null) {
    revalidatePath(SENTINELA_PATH);
    return fail("internal_error", tr("Unexpected response while generating the key."));
  }
  // The mandate is active (mint_mandate_key says so): an api one without a gateway key gets it now.
  const repair = await repairGatewayKey(supabase, parsed.data);
  revalidatePath(SENTINELA_PATH);
  return {
    ok: true,
    minted,
    revoked: rotated.data.revoked,
    ...(repair.gateway === "not_needed" ? {} : { gateway: repair.gateway }),
    ...(repair.gatewayKey === undefined ? {} : { gatewayKey: repair.gatewayKey }),
  };
}

/* -------------------------------------------------------------------------- */
/* pause / revoke (take access away)                                          */
/* -------------------------------------------------------------------------- */

const leverSchema = z.object({ mandateId: uuidSchema, reason: mandateReasonSchema });

export async function pauseMandate(mandateId: string, reason: string): Promise<LeverResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = leverSchema.safeParse({ mandateId, reason });
  if (!parsed.success) {
    return fail(
      "validation_failed",
      tr("Enter the reason (1–{MANDATE_REASON_MAX} characters).", { MANDATE_REASON_MAX }),
    );
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("mandates")
    .update({ status: "paused", paused_reason: parsed.data.reason })
    .eq("id", parsed.data.mandateId)
    .eq("status", "active")
    .select("id");
  if (error !== null) return fail("internal_error", tr("Could not pause the mandate."));
  const changed = (data ?? []).length > 0;
  const gateway = changed ? await reconcileNow() : null;
  revalidatePath(SENTINELA_PATH);
  return { ok: true, changed, gateway };
}

export async function revokeMandate(mandateId: string, reason: string): Promise<LeverResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = leverSchema.safeParse({ mandateId, reason });
  if (!parsed.success) {
    return fail(
      "validation_failed",
      tr("Enter the reason (1–{MANDATE_REASON_MAX} characters).", { MANDATE_REASON_MAX }),
    );
  }

  const supabase = await createClient();
  // The mandates trigger (039) revokes every key minted from it in the same statement.
  const { data, error } = await supabase
    .from("mandates")
    .update({ status: "revoked", paused_reason: parsed.data.reason })
    .eq("id", parsed.data.mandateId)
    .in("status", ["active", "paused", "expired"])
    .select("id");
  if (error !== null) return fail("internal_error", tr("Could not revoke the mandate."));
  const changed = (data ?? []).length > 0;
  const gateway = changed ? await reconcileNow() : null;
  revalidatePath(SENTINELA_PATH);
  return { ok: true, changed, gateway };
}

/* -------------------------------------------------------------------------- */
/* resume (the owner only; the sentinel never does)                           */
/* -------------------------------------------------------------------------- */

const RESUME_REFUSAL: Readonly<Record<MandateResumeRefusal, string>> = {
  not_found: tr("Mandate not found."),
  mandate_revoked: tr("A revoked mandate cannot come back: create a new one."),
  mandate_expired: tr("The mandate has expired: extend it first."),
  agent_inactive: tr("The agent is inactive."),
  invalid_note: tr("Note too long (500 characters max)."),
};

const resumeSchema = z.object({
  mandateId: uuidSchema,
  note: z.string().trim().max(MANDATE_REASON_MAX).optional(),
});

async function resumeOne(
  supabase: Supabase,
  mandateId: string,
  note: string | undefined,
  /** False for the bulk resume, which has no dialog to show a new gateway key's value in. */
  repair: boolean,
): Promise<
  { ok: true; changed: boolean; gateway: GatewayStep; gatewayKey?: GatewayKey } | Failure
> {
  const { data, error } = await supabase.rpc("mandate_resume", {
    p_mandate_id: mandateId,
    ...(note ? { p_note: note } : {}),
  });
  if (error !== null) return fail("internal_error", tr("Could not resume the mandate."));
  const result = mandateResumeResultSchema.safeParse(data);
  if (!result.success) return fail("internal_error", tr("Unexpected response while resuming."));
  if (!result.data.ok) return fail("validation_failed", RESUME_REFUSAL[result.data.reason]);
  // The reconciler never re-enables a key; resuming does, for this mandate's key only.
  if (result.data.gateway_key_id !== null || result.data.meter !== "api" || !repair) {
    const gateway = result.data.changed
      ? await runGatewayStep(result.data.gateway_key_id, (grant, id) => grant.enableVirtualKey(id))
      : "not_needed";
    return { ok: true, changed: result.data.changed, gateway };
  }
  // Active now, on the api meter, and no gateway key yet (an older mandate, or a failed
  // repair): create and bind one, shown once.
  const fixed = await repairGatewayKey(supabase, result.data.mandate_id);
  return {
    ok: true,
    changed: result.data.changed,
    gateway: fixed.gateway,
    ...(fixed.gatewayKey === undefined ? {} : { gatewayKey: fixed.gatewayKey }),
  };
}

export async function resumeMandate(mandateId: string, note?: string): Promise<ResumeResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = resumeSchema.safeParse({ mandateId, note });
  if (!parsed.success) return fail("validation_failed", tr("Invalid request."));

  const supabase = await createClient();
  const result = await resumeOne(
    supabase,
    parsed.data.mandateId,
    parsed.data.note || undefined,
    true,
  );
  revalidatePath(SENTINELA_PATH);
  return result;
}

/**
 * "Retomar as minhas sessões do Mac": every paused mandate from the `mac_sessions` template (the owner's
 * own Claude Code sessions, ADR-0021 D2b), after a kill switch or a pause. Each one is a normal,
 * audited resume. Those mandates are on the subscription meter (no gateway key); an
 * existing key is re-enabled, a missing one is not created here (no dialog to show its value):
 * "Nova chave" on the mandate does that.
 */
export async function resumeMacSessions(): Promise<ResumeMacResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("mandates")
    .select("id")
    .eq("role", "mac_sessions")
    .eq("status", "paused");
  if (error !== null) return fail("internal_error", tr("Could not read the Mac mandates."));

  let resumed = 0;
  let refused = 0;
  const gateway: GatewayStep[] = [];
  for (const row of data ?? []) {
    const result = await resumeOne(supabase, row.id, tr("resume the Mac sessions"), false);
    if (result.ok) {
      if (result.changed) resumed += 1;
      gateway.push(result.gateway);
    } else {
      refused += 1;
    }
  }
  revalidatePath(SENTINELA_PATH);
  return { ok: true, resumed, refused, gateway };
}

/* -------------------------------------------------------------------------- */
/* extend the expiry (capped by the database rule)                            */
/* -------------------------------------------------------------------------- */

const extendSchema = z.object({
  mandateId: uuidSchema,
  expiresAt: z.iso.datetime({ offset: true }),
});

export async function extendMandate(mandateId: string, expiresAt: string): Promise<ExtendResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = extendSchema.safeParse({ mandateId, expiresAt });
  if (!parsed.success) return fail("validation_failed", tr("Invalid date."));

  const supabase = await createClient();
  const { data: mandate, error: readError } = await supabase
    .from("mandates")
    .select("id, status, meter, created_at, expires_at, gateway_key_id")
    .eq("id", parsed.data.mandateId)
    .maybeSingle();
  if (readError !== null) return fail("internal_error", tr("Could not read the mandate."));
  if (mandate === null) return fail("not_found", tr("Mandate not found."));
  if (mandate.status === "revoked")
    return fail("validation_failed", tr("A revoked mandate cannot be extended."));

  const target = Date.parse(parsed.data.expiresAt);
  const max = maxMandateExpiry(mandate.created_at).getTime();
  if (target <= Date.now())
    return fail("validation_failed", tr("The new expiry must be in the future."));
  if (target > max) {
    return fail(
      "validation_failed",
      tr("At most 366 days after the mandate was created (database rule)."),
    );
  }

  const iso = new Date(target).toISOString();
  const { data, error } = await supabase
    .from("mandates")
    .update({ expires_at: iso })
    .eq("id", mandate.id)
    .select("expires_at")
    .maybeSingle();
  if (error !== null || data === null) {
    return fail("validation_failed", tr("The database rejected the new expiry."));
  }
  if (mandate.gateway_key_id === null && mandate.meter === "api" && mandate.status === "active") {
    // No gateway key yet: one is made with the new expiry, shown once.
    const fixed = await repairGatewayKey(supabase, mandate.id);
    revalidatePath(SENTINELA_PATH);
    return {
      ok: true,
      expiresAt: data.expires_at,
      gateway: fixed.gateway,
      ...(fixed.gatewayKey === undefined ? {} : { gatewayKey: fixed.gatewayKey }),
    };
  }
  const gateway =
    mandate.status === "active" || mandate.status === "paused"
      ? await runGatewayStep(mandate.gateway_key_id, (grant, id) =>
          grant.setVirtualKeyExpiry(id, data.expires_at),
        )
      : "not_needed";
  revalidatePath(SENTINELA_PATH);
  return { ok: true, expiresAt: data.expires_at, gateway };
}

/* -------------------------------------------------------------------------- */
/* edit the budget                                                            */
/* -------------------------------------------------------------------------- */

const eurCapSchema = z
  .number({ error: tr("Invalid amount in euros.") })
  .min(0, tr("The budget cannot be negative."))
  .max(MANDATE_EUR_BUDGET_MAX, tr("Budget too high."))
  .refine(hasAtMostFourDecimals, tr("At most 4 decimal places."))
  .nullable();

const budgetSchema = z
  .object({
    mandateId: uuidSchema,
    eurPerDay: eurCapSchema,
    eurPerMonth: eurCapSchema,
    tokensPerMinute: z
      .number({ error: tr("Enter the tokens per minute.") })
      .int(tr("Tokens per minute: a whole number."))
      .positive(tr("Tokens per minute: more than 0."))
      .max(2_147_483_647, tr("Tokens per minute: too high.")),
    note: z
      .string()
      .trim()
      .max(MANDATE_REASON_MAX, tr("Note too long (500 characters max)."))
      .optional(),
  })
  .refine((value) => value.eurPerDay !== null || value.eurPerMonth !== null, {
    message: tr("An API mandate needs a daily or monthly limit."),
  })
  .refine(
    (value) =>
      value.eurPerDay === null ||
      value.eurPerMonth === null ||
      value.eurPerDay <= value.eurPerMonth,
    { message: tr("The daily limit cannot exceed the monthly limit.") },
  );

const BUDGET_REFUSAL: Readonly<Record<MandateSetBudgetRefusal, string>> = {
  not_found: tr("Mandate not found."),
  not_api_meter: tr("Only API mandates have a budget in euros."),
  mandate_revoked: tr("A revoked mandate cannot change: create a new one."),
  mandate_expired: tr("The mandate has expired: extend it first."),
  invalid_budget: tr("Invalid amount in euros (≥ 0, at most 4 decimal places)."),
  budget_missing: tr("An API mandate needs a daily or monthly limit."),
  budget_order: tr(
    "Limits must follow the order per run ≤ per day ≤ per month (the per-run limit does not change here).",
  ),
  invalid_tokens_per_minute: tr("Enter the tokens per minute (more than 0)."),
  invalid_note: tr("Note too long (500 characters max)."),
};

/**
 * "Editar orçamento": the mandate's € per day, € per month and tokens per minute, then the same on
 * its gateway key. The RPC is the authority (admin, the table's checks, the audit row with old and new
 * figures); the gateway follows, best effort, reported as `gateway`. A failed PUT keeps the database
 * change (the reconciler disables the key until they agree: fail closed). Never resumes the mandate
 * and never enables its key: a paused mandate is resumed with "Retomar".
 */
export async function setMandateBudget(
  mandateId: string,
  budget: {
    eurPerDay: number | null;
    eurPerMonth: number | null;
    tokensPerMinute: number;
    note?: string;
  },
): Promise<SetBudgetResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = budgetSchema.safeParse({ mandateId, ...budget });
  if (!parsed.success) {
    return fail("validation_failed", parsed.error.issues[0]?.message ?? tr("Invalid budget."));
  }
  const { eurPerDay, eurPerMonth, tokensPerMinute, note } = parsed.data;

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("mandate_set_budget", {
    p_mandate_id: parsed.data.mandateId,
    // null = no cap at that grain (the generated Args say number; PostgREST passes null through).
    p_eur_per_day: eurPerDay as number,
    p_eur_per_month: eurPerMonth as number,
    p_tokens_per_minute: tokensPerMinute,
    ...(note ? { p_note: note } : {}),
  });
  if (error !== null) return fail("internal_error", tr("Could not save the budget."));
  const result = mandateSetBudgetResultSchema.safeParse(data);
  if (!result.success)
    return fail("internal_error", tr("Unexpected response while saving the budget."));
  if (!result.data.ok) {
    return fail(
      result.data.reason === "not_found" ? "not_found" : "validation_failed",
      BUDGET_REFUSAL[result.data.reason],
    );
  }
  const { status, gateway_key_id: keyId, new: stored } = result.data;
  if (status !== "active" && status !== "paused") {
    // The RPC refuses revoked and expired mandates; anything else is not a shape this page knows.
    revalidatePath(SENTINELA_PATH);
    return fail("internal_error", tr("Unexpected response while saving the budget."));
  }
  // The figures as stored (the database is the truth), on the key the mandate names. Also when
  // nothing changed: a repeat save repairs a PUT that failed before.
  const gateway = await runGatewayStep(keyId, (grant, id) =>
    grant.setVirtualKeyLimits(id, {
      eur_per_day: stored.eur_per_day,
      eur_per_month: stored.eur_per_month,
      tokens_per_minute: stored.tokens_per_minute,
    }),
  );
  revalidatePath(SENTINELA_PATH);
  return {
    ok: true,
    changed: result.data.changed,
    status,
    budget: {
      eurPerDay: stored.eur_per_day,
      eurPerMonth: stored.eur_per_month,
      tokensPerMinute: stored.tokens_per_minute ?? tokensPerMinute,
    },
    gateway,
  };
}

/* -------------------------------------------------------------------------- */
/* sentinel events                                                            */
/* -------------------------------------------------------------------------- */

const resolveSchema = z.object({
  eventId: z.number().int().positive(),
  note: z.string().trim().max(MANDATE_REASON_MAX).optional(),
});

export async function resolveSentinelEvent(
  eventId: number,
  note?: string,
): Promise<ResolveEventResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = resolveSchema.safeParse({ eventId, note });
  if (!parsed.success) return fail("validation_failed", tr("Invalid request."));

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("sentinel_event_resolve", {
    p_event_id: parsed.data.eventId,
    ...(parsed.data.note ? { p_note: parsed.data.note } : {}),
  });
  if (error !== null) return fail("internal_error", tr("Could not mark the event."));
  const result = sentinelEventResolveResultSchema.safeParse(data);
  if (!result.success) return fail("internal_error", tr("Unexpected response."));
  if (!result.data.ok) {
    return fail(
      result.data.reason === "not_found" ? "not_found" : "validation_failed",
      result.data.reason === "not_found" ? tr("Event not found.") : tr("Note too long."),
    );
  }
  revalidatePath(SENTINELA_PATH);
  return { ok: true, changed: result.data.changed };
}
