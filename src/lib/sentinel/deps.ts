import "server-only";

/**
 * The app's side of the sentinel (it runs as service_role, the sentinel and the puller do
 * not): the gateway reconciler's wiring, the Sentinela briefing read, and the health probe's
 * heartbeat age.
 *
 * The Bifrost admin credential exists only here, in the app's server env (`LLM_ADMIN_URL`,
 * `LLM_ADMIN_USER`, `LLM_ADMIN_PASSWORD`); the sentinel never holds it. Absent = the gateway is not
 * installed yet, and the reconciler reports `not_configured`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { timeZone } from "@/i18n/config";
import type { Database, Json } from "@/lib/db/types";
import { log } from "@/lib/log";
import { createServiceClient } from "@/lib/supabase/service";

import { createBifrostAdmin, type BifrostAdmin } from "./bifrost";
import { buildSentinelaSection, type SentinelaSection } from "./briefing";
import type { GatewayMandate, ReconcileDeps } from "./reconcile";

type Client = SupabaseClient<Database>;

export function bifrostAdminFromEnv(
  env: Record<string, string | undefined> = process.env,
): BifrostAdmin | null {
  const baseUrl = env.LLM_ADMIN_URL?.trim();
  const user = env.LLM_ADMIN_USER?.trim();
  const password = env.LLM_ADMIN_PASSWORD;
  if (!baseUrl || !user || !password) return null;
  return createBifrostAdmin({ baseUrl, user, password });
}

export function createReconcileDeps(client: Client = createServiceClient()): ReconcileDeps {
  return {
    admin: bifrostAdminFromEnv(),
    loadMandates: async (): Promise<GatewayMandate[]> => {
      const { data, error } = await client
        .from("mandates")
        .select(
          "id, status, meter, expires_at, allowed_models, eur_per_day, eur_per_month, tokens_per_minute, gateway_key_id",
        )
        // Plus the active api mandates not bound yet: their just-created key is not an orphan.
        .or("gateway_key_id.not.is.null,and(meter.eq.api,status.eq.active)");
      if (error) throw new Error(`supabase: ${error.message}`);
      return (data ?? []).map((m) => ({
        id: m.id,
        status: m.status,
        meter: m.meter,
        expiresAt: m.expires_at,
        allowedModels: m.allowed_models,
        eurPerDay: m.eur_per_day,
        eurPerMonth: m.eur_per_month,
        tokensPerMinute: m.tokens_per_minute,
        gatewayKeyId: m.gateway_key_id,
      }));
    },
    previousDetail: async () => {
      const { data, error } = await client
        .from("service_heartbeats")
        .select("detail")
        .eq("service", "reconciler")
        .maybeSingle();
      if (error) throw new Error(`supabase: ${error.message}`);
      const detail = data?.detail;
      return detail !== null && typeof detail === "object" && !Array.isArray(detail)
        ? (detail as Record<string, unknown>)
        : null;
    },
    heartbeat: async (detail) => {
      const { error } = await client.rpc("reconciler_heartbeat", { p_detail: detail as Json });
      if (error) throw new Error(`supabase: ${error.message}`);
    },
    ledgerSpendSince: async (mandateId, since) => {
      const { data, error } = await client.rpc("ledger_spend_since", {
        p_mandate_id: mandateId,
        p_since: since,
      });
      if (error) throw new Error(`supabase: ${error.message}`);
      const value = Number(data);
      if (!Number.isFinite(value)) throw new Error("ledger_spend_since: not a number");
      return value;
    },
    now: () => new Date(),
    log: (event, fields) => log("info", event, fields),
  };
}

/** The Sentinela section, or null when the RPC is not there (an older database) or fails. */
export async function loadSentinelaSection(
  client: Client,
  now: Date,
): Promise<SentinelaSection | null> {
  const { data, error } = await client.rpc("sentinel_briefing", {
    p_now: now.toISOString(),
    // "Refused attempts yesterday" is the owner's day; the spend windows are UTC whatever is passed.
    p_time_zone: timeZone(),
  });
  if (error || data === null) return null;
  return buildSentinelaSection(data, now);
}

/**
 * The sentinel's last heartbeat: its age in seconds and whether that tick said ok. Null = it never
 * beat. Throws when the read fails.
 */
export async function sentinelHeartbeatState(
  client: Client,
  now: Date,
): Promise<{ ageSeconds: number; ok: boolean } | null> {
  const { data, error } = await client
    .from("service_heartbeats")
    .select("beat_at, detail")
    .eq("service", "sentinel")
    .maybeSingle();
  if (error) throw new Error("heartbeat read failed");
  if (!data) return null;
  const at = Date.parse(data.beat_at);
  if (!Number.isFinite(at)) return null;
  const detail = data.detail;
  const ok =
    detail !== null &&
    typeof detail === "object" &&
    !Array.isArray(detail) &&
    (detail as Record<string, unknown>).ok === true;
  return { ageSeconds: Math.max(0, Math.round((now.getTime() - at) / 1000)), ok };
}
