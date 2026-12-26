/**
 * The torrelume side of docs/02 §6.1 (`torrelume-kanban`, zero-LLM).
 *
 * Mirrors `src/lib/atlas/alert.ts`'s fetch/timeout shape (HMAC V2 over the raw JSON body,
 * an injected `fetch` and an `AbortController` budget so a caller never hangs on a slow Hermes host)
 * but reads its own env (`HERMES_WEBHOOK_BASE_URL`, `HERMES_WEBHOOK_SECRET_KANBAN`) instead of
 * taking them as deps: `postKanbanAction(payload, { fetch?, timeoutMs? })`.
 * Never throws: a failed hand-off is data the caller (`src/actions/delegate.ts`)
 * records on the task, not an exception that would abort a Server Action mid-write.
 */
import "server-only";

import type { HermesKanbanPayload } from "@/lib/contracts/hermes";
import { signHermesWebhook } from "@/lib/crypto/hmac";

/** Hermes route path, docs/02 §6.1. */
export const TORRELUME_KANBAN_PATH = "/webhooks/torrelume-kanban";

/** Default budget for the hand-off. */
export const HERMES_KANBAN_TIMEOUT_MS = 8_000;

export type FetchLike = typeof fetch;

export type PostKanbanErrorCode = "unconfigured" | "timeout" | "network_error" | "http_error";

export type PostKanbanResult =
  | { readonly ok: true; readonly status: number; readonly body?: unknown }
  | {
      readonly ok: false;
      readonly code: PostKanbanErrorCode;
      readonly error: string;
      readonly status?: number;
      readonly body?: unknown;
    };

export interface PostKanbanOptions {
  /** Injectable transport for tests; defaults to the platform `fetch`. */
  fetch?: FetchLike;
  timeoutMs?: number;
  /** Injectable clock for the HMAC timestamp (tests pin it). */
  nowSeconds?: () => number;
}

/** `response.text()` parsed as JSON when it looks like JSON, otherwise the raw text, or `undefined` for an empty body. */
async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Signs `payload` with HMAC V2 and POSTs it to `${HERMES_WEBHOOK_BASE_URL}/webhooks/torrelume-kanban`.
 * Missing env is reported as `{ ok: false, code: 'unconfigured' }` before any network call.
 */
export async function postKanbanAction(
  payload: HermesKanbanPayload,
  options: PostKanbanOptions = {},
): Promise<PostKanbanResult> {
  const baseUrl = process.env.HERMES_WEBHOOK_BASE_URL;
  if (!baseUrl) {
    return {
      ok: false,
      code: "unconfigured",
      error: "HERMES_WEBHOOK_BASE_URL is not configured",
    };
  }

  const secret = process.env.HERMES_WEBHOOK_SECRET_KANBAN;
  if (!secret) {
    return {
      ok: false,
      code: "unconfigured",
      error: "HERMES_WEBHOOK_SECRET_KANBAN is not configured",
    };
  }

  const url = `${baseUrl.replace(/\/+$/, "")}${TORRELUME_KANBAN_PATH}`;
  // Signed over the raw bytes we send, never a re-serialised object (docs/02 §1.4).
  const rawBody = JSON.stringify(payload);
  const signed = signHermesWebhook(
    rawBody,
    secret,
    options.nowSeconds ? options.nowSeconds() : undefined,
  );

  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? HERMES_KANBAN_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: signed.headers,
      body: rawBody,
      signal: controller.signal,
    });
    const body = await readBody(response);

    if (!response.ok) {
      return {
        ok: false,
        code: "http_error",
        status: response.status,
        error: `hermes: HTTP ${response.status}`,
        body,
      };
    }
    return { ok: true, status: response.status, body };
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return {
        ok: false,
        code: "timeout",
        error: `hermes: timed out after ${timeoutMs}ms`,
      };
    }
    return {
      ok: false,
      code: "network_error",
      error: `hermes: ${error instanceof Error ? error.message : "unknown error"}`,
    };
  } finally {
    clearTimeout(timer);
  }
}
