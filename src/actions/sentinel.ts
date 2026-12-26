"use server";

/**
 * "Parar tudo" (ADR-0021 D4), the server side of the kill-switch button on
 * the Sentinela page, and "Reativar chaves globais", its way back for the keys.
 *
 * Same steps as the rest of `src/actions`: `getAdminUser()` first, Zod second, the cookie-backed
 * client third, so `kill_switch()` runs as the owner's own session and its `is_admin()` gate is the real
 * authorisation (the database refuses anyone else, whatever this file does). It pauses every active
 * mandate, suspends every live global key (the Hermes profiles, Atlas, ingest: migration 080) and
 * writes the critical event the sentinel pushes to the owner. It does not stop the Hermes profiles' own
 * calls to the model providers (their provider keys are not torrelume's): only the providers' limits
 * cap that for now, and the dialog says so.
 *
 * Then, best effort, the gateway reconciler runs once right away (service role + the Bifrost admin
 * credential, both server-only), so the gateway keys are disabled now instead of at the next minute.
 * And (ADR-0029 A1 (2)) the Atlas call hand-offs the kill switch marked `stopped` are stopped upstream.
 * A reconciler failure never fails the action: the database side is what stops torrelume access, and the
 * cron run repeats the gateway side every minute.
 */
import { tr } from "@/i18n/sentinel";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { createReconcileDeps } from "@/lib/sentinel/deps";
import { stopKilledCallHandoffs } from "@/lib/voice/kill";
import { runReconcile, type GatewayState } from "@/lib/sentinel/reconcile";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";

import type { ActionError, ActionErrorCode } from "./projects";

const UNAUTHORIZED = tr("Admin session required.");

const killSwitchInputSchema = z.object({
  reason: z.string().trim().max(300).optional(),
});

const killSwitchRpcSchema = z.object({
  paused: z.number().int().min(0),
  mandate_ids: z.array(z.string()),
  event_id: z.number().int().positive(),
  // Migration 080. Optional so a database still on 051 reads as "no key suspended", not a failure.
  suspended_keys: z.number().int().min(0).optional(),
});

export type KillSwitchInput = z.input<typeof killSwitchInputSchema>;

export type KillSwitchResult =
  | {
      readonly ok: true;
      readonly paused: number;
      readonly mandateIds: readonly string[];
      readonly eventId: number;
      /** Global keys (Hermes, Atlas, ingest) suspended by this call. */
      readonly suspendedKeys: number;
      /** The immediate gateway pass; null when it could not run (the minute cron will). */
      readonly gateway: {
        readonly state: GatewayState;
        readonly disabled: number;
        readonly deleted: number;
      } | null;
    }
  | { readonly ok: false; readonly error: ActionError };

const fail = (code: ActionErrorCode, message: string): KillSwitchResult => ({
  ok: false,
  error: { code, message },
});

export async function killSwitch(input: KillSwitchInput = {}): Promise<KillSwitchResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = killSwitchInputSchema.safeParse(input);
  if (!parsed.success) return fail("validation_failed", tr("Invalid reason (300 characters max)."));

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("kill_switch", {
    p_reason: parsed.data.reason ?? tr("Stop everything (Sentinel page)"),
  });
  if (error !== null) return fail("internal_error", tr("The kill switch failed in the database."));
  const result = killSwitchRpcSchema.safeParse(data);
  if (!result.success)
    return fail("internal_error", tr("Unexpected response from the kill switch."));

  let gateway: Extract<KillSwitchResult, { ok: true }>["gateway"] = null;
  try {
    const outcome = await runReconcile(createReconcileDeps());
    gateway = { state: outcome.gateway, disabled: outcome.disabled, deleted: outcome.deleted };
  } catch {
    gateway = null;
  }

  // ADR-0029 A1 (2): the kill_switch transaction already ended open calls and marked running
  // hand-offs `stopped`; now stop those runs upstream (`stopAtlasRun`, once each). Best effort:
  // the call sweep repeats it every minute.
  try {
    await stopKilledCallHandoffs();
  } catch {
    // The sweep (POST /api/cron/atlas-calls) catches up.
  }

  revalidatePath("/");
  return {
    ok: true,
    paused: result.data.paused,
    mandateIds: result.data.mandate_ids,
    eventId: result.data.event_id,
    suspendedKeys: result.data.suspended_keys ?? 0,
    gateway,
  };
}

/* -------------------------------------------------------------------------- */
/* "Reativar chaves globais"                                                  */
/* -------------------------------------------------------------------------- */

const resumeKeysInputSchema = z.object({
  note: z.string().trim().max(500).optional(),
});

/** `global_keys_resume(note?)` (migration 080). */
const resumeKeysRpcSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), resumed: z.number().int().min(0), key_ids: z.array(z.string()) }),
  z.object({ ok: z.literal(false), reason: z.string().max(64) }),
]);

export type ResumeGlobalKeysInput = z.input<typeof resumeKeysInputSchema>;

export type ResumeGlobalKeysResult =
  | { readonly ok: true; readonly resumed: number }
  | { readonly ok: false; readonly error: ActionError };

/**
 * Clears the suspension "Parar tudo" put on the global keys (the Hermes profiles, Atlas, ingest),
 * on the owner's cookie session: `global_keys_resume()` checks `is_admin()` and writes one audit row.
 * Mandates stay paused (they are resumed one by one).
 */
export async function resumeGlobalKeys(
  input: ResumeGlobalKeysInput = {},
): Promise<ResumeGlobalKeysResult> {
  const admin = await getAdminUser();
  if (admin === null) return { ok: false, error: { code: "unauthorized", message: UNAUTHORIZED } };

  const parsed = resumeKeysInputSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: { code: "validation_failed", message: tr("Invalid note (500 characters max).") },
    };
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("global_keys_resume", {
    p_note: parsed.data.note ?? tr("Reactivate global keys (Sentinel page)"),
  });
  if (error !== null) {
    return {
      ok: false,
      error: { code: "internal_error", message: tr("Could not reactivate the global keys.") },
    };
  }
  const result = resumeKeysRpcSchema.safeParse(data);
  if (!result.success) {
    return {
      ok: false,
      error: {
        code: "internal_error",
        message: tr("Unexpected response while reactivating the keys."),
      },
    };
  }
  if (!result.data.ok) {
    return {
      ok: false,
      error: { code: "validation_failed", message: tr("Invalid note (500 characters max).") },
    };
  }
  revalidatePath("/sentinela");
  revalidatePath("/settings");
  return { ok: true, resumed: result.data.resumed };
}
