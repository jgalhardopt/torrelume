import "server-only";

/**
 * `app_settings` reader/writer (docs/01 §9.12, ADR-0010).
 *
 * Reads go through the **service-role** client: `triage()` runs inside the
 * `/api/jarvis/monitor` route, which has no user session at all, and the
 * `admin_all` RLS policy would return zero rows there (docs/01 §5). Writes come
 * from a server action with the admin session, so they use the cookie-backed
 * client and stay subject to RLS — the same "admin check is defence in depth,
 * RLS is the authorisation" split every other action follows.
 *
 * Settings never hold secrets: a row names a provider and a model, the API keys
 * stay in the environment (ADR-0010).
 */
import type { Json } from "@/lib/db/types";
import {
  DEFAULT_DEEPSEEK_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  DEFAULT_QWEN_MODEL,
} from "@/lib/llm/models";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";

import {
  DEFAULT_LLM_TRIAGE_SETTINGS,
  LLM_PROVIDER_NAMES,
  LLM_TRIAGE_SETTING_KEY,
  llmTriageSettingsSchema,
  type LlmProviderId,
  type LlmTriageSettings,
} from "./llm";

/** Reads one setting's `value`, or `null` when the row is absent. Never throws on a missing row. */
export async function getAppSetting(key: string): Promise<Json | null> {
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("app_settings")
    .select("value")
    .eq("key", key)
    .maybeSingle();

  if (error !== null) {
    throw new Error(`torrelume settings: failed to read app_settings.${key} — ${error.message}`);
  }
  return data?.value ?? null;
}

/**
 * Upserts one setting from a server action. `updatedBy` is the admin's
 * `auth.users.id` so the row records who changed the model, which is the only
 * audit docs/01 §9.12 asks for.
 */
export async function setAppSetting(
  key: string,
  value: Json,
  updatedBy: string | null,
): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase
    .from("app_settings")
    .upsert({ key, value, updated_by: updatedBy, updated_at: new Date().toISOString() });

  if (error !== null) {
    throw new Error(`torrelume settings: failed to write app_settings.${key} — ${error.message}`);
  }
}

/**
 * Deliberately short-lived cache, NOT a per-process one. A monitor request runs
 * one triage; caching the row for a few seconds saves the duplicate read when a
 * burst of webhooks arrives together, and the TTL guarantees a model change made
 * in Settings is live within `TRIAGE_SETTINGS_TTL_MS` even on a warm serverless
 * instance. `invalidateTriageSettingsCache()` makes the change immediate for the
 * action that wrote it.
 */
const TRIAGE_SETTINGS_TTL_MS = 15_000;

let cached: { readonly value: LlmTriageSettings; readonly expiresAt: number } | null = null;

/** Drops the cached chain — called by `updateLlmTriageSettings` after a successful write. */
export function invalidateTriageSettingsCache(): void {
  cached = null;
}

const isProviderId = (value: string | undefined): value is LlmProviderId =>
  typeof value === "string" && (LLM_PROVIDER_NAMES as readonly string[]).includes(value);

const envModelFor = (provider: LlmProviderId): string | undefined => {
  if (provider === "gemini") return process.env.GEMINI_MODEL?.trim() || undefined;
  if (provider === "deepseek") return process.env.DEEPSEEK_MODEL?.trim() || undefined;
  if (provider === "qwen") return process.env.QWEN_MODEL?.trim() || undefined;
  return undefined;
};

/** Only OpenRouter was never env-configurable, so it has just a catalog default. */
const DEFAULT_MODEL_BY_PROVIDER: Readonly<Record<LlmProviderId, string>> = {
  gemini: DEFAULT_GEMINI_MODEL,
  deepseek: DEFAULT_DEEPSEEK_MODEL,
  openrouter: DEFAULT_OPENROUTER_MODEL,
  qwen: DEFAULT_QWEN_MODEL,
};

/**
 * The choice made by env vars alone, kept so an existing deployment does not change
 * model the day the table ships: `ATLAS_LLM_PROVIDER` is the primary and "the
 * other one" is the fallback, each with its `*_MODEL` env var. Returns `null`
 * when none of the three vars is set — a fresh deploy gets
 * `DEFAULT_LLM_TRIAGE_SETTINGS` instead.
 */
export function legacyEnvTriageSettings(): LlmTriageSettings | null {
  const rawProvider = process.env.ATLAS_LLM_PROVIDER?.trim();
  const geminiModel = process.env.GEMINI_MODEL?.trim();
  const deepseekModel = process.env.DEEPSEEK_MODEL?.trim();
  if (!rawProvider && !geminiModel && !deepseekModel) return null;

  const primary: LlmProviderId = isProviderId(rawProvider) ? rawProvider : "gemini";
  const fallback: LlmProviderId = primary === "gemini" ? "deepseek" : "gemini";
  const modelFor = (provider: LlmProviderId): string =>
    envModelFor(provider) ?? DEFAULT_MODEL_BY_PROVIDER[provider];

  return {
    primary: { provider: primary, model: modelFor(primary) },
    fallback: { provider: fallback, model: modelFor(fallback) },
  };
}

/**
 * The chain `triage()` runs: the `llm.triage` row when it exists and validates,
 * otherwise the legacy env chain, otherwise the ADR-0010 default pair. A row
 * that fails `llmTriageSettingsSchema` (hand-edited in the SQL editor, or
 * written by an older shape) is ignored rather than fatal — triage degrading to
 * the env chain beats triage not running at all.
 */
export async function resolveTriageSettings(): Promise<LlmTriageSettings> {
  const now = Date.now();
  if (cached !== null && cached.expiresAt > now) return cached.value;

  let resolved: LlmTriageSettings | null = null;
  try {
    const raw = await getAppSetting(LLM_TRIAGE_SETTING_KEY);
    if (raw !== null) {
      const parsed = llmTriageSettingsSchema.safeParse(raw);
      if (parsed.success) resolved = parsed.data;
    }
  } catch {
    // Database unreachable or misconfigured — fall through to the env chain.
  }

  const value = resolved ?? legacyEnvTriageSettings() ?? DEFAULT_LLM_TRIAGE_SETTINGS;
  cached = { value, expiresAt: Date.now() + TRIAGE_SETTINGS_TTL_MS };
  return value;
}
