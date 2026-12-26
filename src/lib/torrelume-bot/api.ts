/**
 * ADR-0026 D10, A6 — the four Bot API calls torrelume's own bot makes
 * (`TORRELUME_BOT_TOKEN`): send a message with buttons, answer a tap, edit a message, long-poll
 * `getUpdates`. Not Atlas's bot (`TELEGRAM_BOT_TOKEN`, `src/lib/telegram/client.ts`): a tap on
 * Atlas's bot reaches Hermes, so Atlas would be the one saying "Alex said yes" (ADR-0026 fact 2).
 *
 * Like the Atlas client, nothing here throws: every failure is `{ ok: false, error }`, and the
 * error never carries the token (the URL is never logged or returned).
 */

const TELEGRAM_API_BASE = "https://api.telegram.org";

/** Sends, answers and edits must not hold a request open. */
export const BOT_CALL_TIMEOUT_MS = 5_000;
/** getUpdates waits up to this long on Telegram's side for a tap (long poll). */
export const LONG_POLL_SECONDS = 25;

export type FetchLike = typeof fetch;

export interface BotDeps {
  readonly token: string;
  readonly fetch?: FetchLike;
}

export interface BotResult<T> {
  readonly ok: boolean;
  readonly result?: T;
  readonly error?: string;
}

export interface InlineButton {
  readonly text: string;
  /** 1–64 bytes (Telegram's limit). */
  readonly callback_data: string;
}

/** The slice of a Telegram `Update` torrelume reads. */
export interface TelegramUpdate {
  readonly update_id: number;
  readonly callback_query?: TelegramCallbackQuery;
  readonly message?: {
    readonly message_id: number;
    readonly chat: { readonly id: number };
    readonly from?: { readonly id: number };
    readonly text?: string;
  };
}

export interface TelegramCallbackQuery {
  readonly id: string;
  readonly from: { readonly id: number };
  readonly data?: string;
  readonly message?: { readonly message_id: number; readonly chat: { readonly id: number } };
}

interface ApiEnvelope<T> {
  ok?: boolean;
  description?: string;
  result?: T;
}

async function call<T>(
  deps: BotDeps,
  method: string,
  body: Record<string, unknown>,
  timeoutMs: number,
): Promise<BotResult<T>> {
  if (!deps.token) return { ok: false, error: "TORRELUME_BOT_TOKEN is not configured" };
  const doFetch = deps.fetch ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await doFetch(`${TELEGRAM_API_BASE}/bot${deps.token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    let payload: ApiEnvelope<T> | null = null;
    try {
      payload = (await response.json()) as ApiEnvelope<T>;
    } catch {
      payload = null;
    }
    if (!response.ok || payload?.ok !== true) {
      return { ok: false, error: `telegram: ${payload?.description ?? `HTTP ${response.status}`}` };
    }
    return payload.result === undefined ? { ok: true } : { ok: true, result: payload.result };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return { ok: false, error: `telegram: timed out after ${timeoutMs}ms` };
    }
    return { ok: false, error: "telegram: network error" };
  } finally {
    clearTimeout(timer);
  }
}

/** One row per button, as Telegram's `inline_keyboard` wants it. */
function keyboard(rows: readonly (readonly InlineButton[])[]): Record<string, unknown> {
  return { inline_keyboard: rows };
}

export function sendMessageWithButtons(
  deps: BotDeps,
  input: { chatId: string; text: string; rows: readonly (readonly InlineButton[])[] },
): Promise<BotResult<{ message_id: number }>> {
  return call(
    deps,
    "sendMessage",
    {
      chat_id: input.chatId,
      text: input.text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: keyboard(input.rows),
    },
    BOT_CALL_TIMEOUT_MS,
  );
}

export function sendPlainMessage(
  deps: BotDeps,
  input: { chatId: string | number; text: string },
): Promise<BotResult<{ message_id: number }>> {
  return call(
    deps,
    "sendMessage",
    { chat_id: input.chatId, text: input.text },
    BOT_CALL_TIMEOUT_MS,
  );
}

/** Stops the spinner on the owner's button; `text` shows as a short toast. */
export function answerCallbackQuery(
  deps: BotDeps,
  input: { callbackQueryId: string; text?: string },
): Promise<BotResult<boolean>> {
  return call(
    deps,
    "answerCallbackQuery",
    { callback_query_id: input.callbackQueryId, ...(input.text ? { text: input.text } : {}) },
    BOT_CALL_TIMEOUT_MS,
  );
}

/**
 * Replaces the text and drops the buttons (no `reply_markup`). Telegram answers "message is not
 * modified" when the text is already the same: that is success here (a second tap, a replay, the
 * app and a tap editing the same message).
 */
export async function editMessageText(
  deps: BotDeps,
  input: { chatId: string | number; messageId: number; text: string },
): Promise<BotResult<unknown>> {
  const result = await call<unknown>(
    deps,
    "editMessageText",
    {
      chat_id: input.chatId,
      message_id: input.messageId,
      text: input.text,
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
      reply_markup: keyboard([]),
    },
    BOT_CALL_TIMEOUT_MS,
  );
  if (!result.ok && result.error?.includes("message is not modified")) return { ok: true };
  return result;
}

/**
 * Long poll: waits up to `LONG_POLL_SECONDS` on Telegram's side. `offset` confirms every update
 * below it (Telegram forgets them). Only taps and messages are asked for.
 */
export function getUpdates(
  deps: BotDeps,
  input: { offset: number; timeoutSeconds?: number },
): Promise<BotResult<TelegramUpdate[]>> {
  const timeoutSeconds = input.timeoutSeconds ?? LONG_POLL_SECONDS;
  return call(
    deps,
    "getUpdates",
    {
      offset: input.offset,
      timeout: timeoutSeconds,
      limit: 20,
      allowed_updates: ["callback_query", "message"],
    },
    // The HTTP call must outlive the long poll.
    (timeoutSeconds + 10) * 1000,
  );
}
