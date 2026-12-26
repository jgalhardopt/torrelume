/**
 * Telegram Bot API `sendMessage` — the fallback channel for a `critical`
 * verdict when Hermes/Atlas cannot be reached (docs/02 §3).
 *
 * This is the *last* line of defence in the alert path, so it never throws:
 * every failure (no token, HTTP error, timeout, malformed body) comes back as
 * `{ ok: false, error }` and the monitor route records it on the decision row.
 */

const TELEGRAM_API_BASE = "https://api.telegram.org";

/** Same 5 s budget as the Hermes hand-off; Atlas alerts must not hold a request open. */
export const TELEGRAM_TIMEOUT_MS = 5_000;

export type FetchLike = typeof fetch;

export interface SendTelegramMessageInput {
  chatId: string;
  text: string;
  /** Only `HTML` is used by torrelume; escape with `escapeHtml` before sending. */
  parseMode?: "HTML";
  disableNotification?: boolean;
}

export interface SendTelegramMessageDeps {
  botToken: string | undefined;
  fetch?: FetchLike;
  timeoutMs?: number;
}

export interface TelegramSendResult {
  ok: boolean;
  messageId?: number;
  error?: string;
}

/** Telegram's HTML parse mode requires exactly these three entities escaped. */
export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

interface TelegramApiResponse {
  ok?: boolean;
  description?: string;
  result?: { message_id?: number };
}

export async function sendTelegramMessage(
  input: SendTelegramMessageInput,
  deps: SendTelegramMessageDeps,
): Promise<TelegramSendResult> {
  const token = deps.botToken;
  if (!token) return { ok: false, error: "TELEGRAM_BOT_TOKEN is not configured" };
  if (!input.chatId) return { ok: false, error: "chat id is not configured" };

  const doFetch = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? TELEGRAM_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await doFetch(`${TELEGRAM_API_BASE}/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: input.chatId,
        text: input.text,
        ...(input.parseMode ? { parse_mode: input.parseMode } : {}),
        ...(input.disableNotification === undefined
          ? {}
          : { disable_notification: input.disableNotification }),
        link_preview_options: { is_disabled: true },
      }),
      signal: controller.signal,
    });

    let payload: TelegramApiResponse | null = null;
    try {
      payload = (await response.json()) as TelegramApiResponse;
    } catch {
      payload = null;
    }

    if (!response.ok || payload?.ok !== true) {
      const description = payload?.description ?? `HTTP ${response.status}`;
      return { ok: false, error: `telegram: ${description}` };
    }

    const messageId = payload.result?.message_id;
    return messageId === undefined ? { ok: true } : { ok: true, messageId };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return { ok: false, error: `telegram: timed out after ${timeoutMs}ms` };
    }
    return {
      ok: false,
      error: `telegram: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
