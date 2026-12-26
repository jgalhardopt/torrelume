/**
 * The two outbound alert channels (docs/02 §3 "Dispatch").
 *
 * `critical` → HMAC V2 POST to Hermes `/webhooks/atlas-alert`, which turns it
 * into a Telegram message plus a voice note (docs/02 §6.2). If Hermes is
 * unreachable or answers non-2xx, `src/lib/telegram/client.ts` sends the owner the
 * text directly. Both calls take an injected `fetch` and a 5 s budget so the
 * Database Webhook never waits on a hung Hermes host.
 */
import type { AtlasAlertPayload } from "@/lib/contracts/hermes";
import { signHermesWebhook } from "@/lib/crypto/hmac";

/** Hermes route path, docs/02 §6.2. */
export const ATLAS_ALERT_PATH = "/webhooks/atlas-alert";

/** Budget for the Hermes hand-off; the DB webhook must return quickly. */
export const HERMES_ALERT_TIMEOUT_MS = 5_000;

export type FetchLike = typeof fetch;

export interface HermesAlertDeps {
  baseUrl: string | undefined;
  secret: string | undefined;
  fetch: FetchLike;
  timeoutMs?: number;
  /** Injectable clock for the HMAC timestamp (tests pin it). */
  nowSeconds?: () => number;
}

export interface HermesAlertResult {
  ok: boolean;
  status?: number;
  error?: string;
}

/** Never throws: a failed hand-off is data, because Telegram is next in line. */
export async function sendHermesAlert(
  payload: AtlasAlertPayload,
  deps: HermesAlertDeps,
): Promise<HermesAlertResult> {
  if (!deps.baseUrl) return { ok: false, error: "HERMES_WEBHOOK_BASE_URL is not configured" };
  if (!deps.secret) return { ok: false, error: "HERMES_WEBHOOK_SECRET_ALERT is not configured" };

  const url = `${deps.baseUrl.replace(/\/+$/, "")}${ATLAS_ALERT_PATH}`;
  // Signed over the raw bytes we send, never a re-serialised object (docs/02 §1.4).
  const rawBody = JSON.stringify(payload);
  const signed = signHermesWebhook(
    rawBody,
    deps.secret,
    deps.nowSeconds ? deps.nowSeconds() : undefined,
  );

  const timeoutMs = deps.timeoutMs ?? HERMES_ALERT_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await deps.fetch(url, {
      method: "POST",
      headers: signed.headers,
      body: rawBody,
      signal: controller.signal,
    });
    if (!response.ok) {
      return { ok: false, status: response.status, error: `hermes: HTTP ${response.status}` };
    }
    return { ok: true, status: response.status };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return { ok: false, error: `hermes: timed out after ${timeoutMs}ms` };
    }
    return {
      ok: false,
      error: `hermes: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The canvas deep link the owner gets in every alert:
 * `${NEXT_PUBLIC_SITE_URL}/?project=<id>&task=<id>`. Inbox tasks have no
 * project, so the parameter is dropped rather than sent empty.
 */
export function taskDeepLink(siteUrl: string, taskId: string, projectId: string | null): string {
  const base = siteUrl.replace(/\/+$/, "");
  const params = new URLSearchParams();
  if (projectId) params.set("project", projectId);
  params.set("task", taskId);
  return `${base}/?${params.toString()}`;
}
