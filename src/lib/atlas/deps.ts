import "server-only";

import { triage } from "@/lib/llm/triage";
import { createRateLimiter } from "@/lib/ratelimit";
import { siteUrl } from "@/lib/site-url";
import { createServiceClient } from "@/lib/supabase/service";

import { DEFAULT_DAILY_TRIAGE_LIMIT, type MonitorDeps } from "./service";
import { createSupabaseAtlasRepository } from "./supabase-repository";

/** Alerts and model calls are counted per process (torrelume runs as one). */
const limiter = createRateLimiter();

function dailyTriageLimit(): number {
  const value = process.env.ATLAS_TRIAGE_DAILY_LIMIT?.trim() ?? "";
  return /^\d+$/.test(value) ? Number(value) : DEFAULT_DAILY_TRIAGE_LIMIT;
}

/**
 * Production wiring for `handleMonitor`: a service-role client (RLS bypassed —
 * docs/01 §5), the real `triage()` (chain from the `llm.triage` app setting), the
 * platform `fetch`, and the environment the dispatch needs.
 *
 * Env is read here and nowhere deeper, so the service and both alert clients
 * stay pure and unit-testable.
 */
export function createMonitorDeps(): MonitorDeps {
  const client = createServiceClient();

  return {
    repo: createSupabaseAtlasRepository(client),
    now: () => new Date(),
    triage: (input) => triage(input),
    fetch: (...args) => fetch(...args),
    limiter,
    config: {
      webhookSecret: process.env.SUPABASE_WEBHOOK_SECRET,
      siteUrl: siteUrl(),
      hermesBaseUrl: process.env.HERMES_WEBHOOK_BASE_URL,
      hermesAlertSecret: process.env.HERMES_WEBHOOK_SECRET_ALERT,
      telegramBotToken: process.env.TELEGRAM_BOT_TOKEN,
      telegramChatId: process.env.TELEGRAM_ADMIN_CHAT_ID,
      quietHours: process.env.ATLAS_QUIET_HOURS,
      alertChannel:
        process.env.ATLAS_ALERT_CHANNEL?.trim().toLowerCase() === "hermes" ? "hermes" : "telegram",
      dailyTriageLimit: dailyTriageLimit(),
    },
  };
}
