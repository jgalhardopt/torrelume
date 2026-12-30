import "server-only";

/**
 * ADR-0029 D6, A1 (2): the Sentinela "Voz" panel's reads.
 *
 *   - this month's `voice` ledger rows (the admin's cookie session: RLS `admin_read`): the
 *     € spent and how many calls were billed. The ledger row outlives a deleted call, so the
 *     month's spend does not drop when the owner deletes one;
 *   - this month's `atlas_calls` usage columns (cookie session again): today's minutes as
 *     the token route counts them (`usageSoFar`, open calls at their bound);
 *   - "Parar tudo" (`atlas_call_voice_stopped()`, service_role only): the same store call the token
 *     route makes, after the admin check, as `sentinela_overview` is read in `data.ts`;
 *   - the limits from `readCallConfig()`: only the three numbers and whether a key is set leave
 *     this file, never the key.
 *
 * A failed read is null in its own field (the panel says it could not read it), never zero.
 */
import { DEMO_MODE } from "@/lib/demo/flag";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getAdminUser } from "@/lib/supabase/session";
import type { VoiceView } from "@/components/sentinel/types";
import { voicePanelNumbers } from "@/lib/voice/calls-view";
import { readCallConfig } from "@/lib/voice/config";
import { createSupabaseCallStore } from "@/lib/voice/supabase-store";
import { monthRange } from "@/lib/voice/time";

/** Null without an admin session (the page then shows the panel as unavailable). */
export async function loadVoiceSentinela(now: Date = new Date()): Promise<VoiceView | null> {
  if ((await getAdminUser()) === null) return null;
  const config = readCallConfig();
  const limits = {
    maxMinutes: config.maxMinutes,
    dayMinutes: config.dayMinutes,
    monthEur: config.monthEur,
  };
  const month = monthRange(now);
  const supabase = await createClient();

  const [ledgerRes, callsRes, stopped] = await Promise.all([
    supabase
      .from("usage_ledger")
      .select("cost_eur, occurred_at")
      .eq("meter", "voice")
      .gte("occurred_at", month.from.toISOString())
      .lt("occurred_at", month.to.toISOString())
      .limit(5000),
    supabase
      .from("atlas_calls")
      .select("id, started_at, ended_at, seconds, max_seconds, cost_eur")
      .gte("started_at", month.from.toISOString())
      .lt("started_at", month.to.toISOString())
      .limit(5000),
    readStopped(),
  ]);

  return {
    ...voicePanelNumbers({
      ledger: ledgerRes.error === null ? (ledgerRes.data ?? []) : null,
      calls: callsRes.error === null ? (callsRes.data ?? []) : null,
      limits,
      now,
      stopped,
    }),
    // The demo's invented studio has voice; a real call is refused where it would start.
    configured: DEMO_MODE || config.apiKey !== null,
  };
}

async function readStopped(): Promise<boolean | null> {
  try {
    return await createSupabaseCallStore(createServiceClient()).voiceStopped();
  } catch {
    return null;
  }
}
