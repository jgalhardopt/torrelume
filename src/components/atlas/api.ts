/**
 * The browser end of `/api/atlas/*` (docs/02 §10, ADR-0025).
 *
 * `streamChat` POSTs to `/api/atlas/chat` with `fetch` (EventSource cannot POST) and reads the
 * body with the same SSE parser the server uses. It resolves once, with how the turn ended:
 *  - `ended`   — the stream's own `done` or `error` frame arrived (it is also passed to `onEvent`);
 *  - `aborted` — the caller aborted the signal (the Stop button); never an error;
 *  - `refused` — a JSON error before the stream opened (401, 429, 502, 503…);
 *  - `broken`  — the body ended without a terminal frame, or the network dropped mid-turn.
 */
import { tr } from "@/i18n/atlas";
import {
  ATLAS_ERROR_MESSAGES,
  decodeChatEvent,
  isTerminalChatEvent,
  type AtlasChatEvent,
  type AtlasErrorCode,
  type ChatRequest,
} from "@/lib/atlas/chat-contract";
import { parseSSE } from "@/lib/atlas/sse";

export const NETWORK_MESSAGE = tr("No connection to {app}. Check your network.");

export interface ApiFailure {
  readonly ok: false;
  /** 0 when the request never got an answer. */
  readonly status: number;
  readonly code: AtlasErrorCode | "network" | "unknown";
  readonly message: string;
}

export type ApiResult<T> = { readonly ok: true; readonly data: T } | ApiFailure;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** A non-2xx response → a failure with the server's fixed sentence when it sent one. */
export async function failureOf(response: Response): Promise<ApiFailure> {
  let code: AtlasErrorCode | "unknown" = "unknown";
  let message = "";
  try {
    const body: unknown = await response.json();
    const error = isRecord(body) && isRecord(body.error) ? body.error : null;
    if (error !== null && typeof error.code === "string" && error.code in ATLAS_ERROR_MESSAGES) {
      code = error.code as AtlasErrorCode;
    }
    if (error !== null && typeof error.message === "string") message = error.message;
  } catch {
    // Not JSON (a proxy page): fall back on the status.
  }
  if (code === "unknown") {
    if (response.status === 503) code = "atlas_offline";
    else if (response.status === 502) code = "atlas_misconfigured";
  }
  if (message === "") {
    message =
      code === "unknown"
        ? tr("Error {status}.", { status: response.status })
        : ATLAS_ERROR_MESSAGES[code];
  }
  return { ok: false, status: response.status, code, message };
}

const networkFailure = (): ApiFailure => ({
  ok: false,
  status: 0,
  code: "network",
  message: NETWORK_MESSAGE,
});

/** A JSON call to `/api/atlas/*`. */
export async function atlasApi<T>(
  path: string,
  init: { method?: "GET" | "POST" | "PATCH" | "DELETE"; json?: unknown } = {},
): Promise<ApiResult<T>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: init.method ?? "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers:
        init.json === undefined
          ? { accept: "application/json" }
          : { accept: "application/json", "content-type": "application/json" },
      body: init.json === undefined ? undefined : JSON.stringify(init.json),
    });
  } catch {
    return networkFailure();
  }
  if (!response.ok) return failureOf(response);
  try {
    return { ok: true, data: (await response.json()) as T };
  } catch {
    return {
      ok: false,
      status: response.status,
      code: "unknown",
      message: tr("Invalid response."),
    };
  }
}

export type ChatOutcome =
  | { readonly kind: "ended"; readonly event: AtlasChatEvent }
  | { readonly kind: "aborted" }
  | { readonly kind: "refused"; readonly failure: ApiFailure }
  | { readonly kind: "broken" };

export interface StreamChatOptions {
  readonly body: ChatRequest;
  readonly signal: AbortSignal;
  readonly onEvent: (event: AtlasChatEvent) => void;
}

export async function streamChat({
  body,
  signal,
  onEvent,
}: StreamChatOptions): Promise<ChatOutcome> {
  let response: Response;
  try {
    response = await fetch("/api/atlas/chat", {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      headers: { accept: "text/event-stream", "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  } catch {
    return signal.aborted ? { kind: "aborted" } : { kind: "refused", failure: networkFailure() };
  }

  const type = response.headers.get("content-type") ?? "";
  if (!response.ok || !type.includes("text/event-stream") || response.body === null) {
    if (signal.aborted) return { kind: "aborted" };
    return { kind: "refused", failure: await failureOf(response) };
  }

  try {
    for await (const frame of parseSSE(response.body, { signal })) {
      const event = decodeChatEvent(frame);
      if (event === null) continue;
      onEvent(event);
      if (isTerminalChatEvent(event)) return { kind: "ended", event };
    }
  } catch {
    // A dropped connection or the abort below.
  }
  return signal.aborted ? { kind: "aborted" } : { kind: "broken" };
}
