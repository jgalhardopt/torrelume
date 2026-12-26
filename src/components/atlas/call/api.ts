/**
 * The browser end of `/api/atlas/call/*` (docs/02 §11).
 *
 * Every call answers `CallResult`: the data, or a failure that carries the route's code, its
 * fixed `message` and its `details` (`call_active` → the other call's id, `call_limit` →
 * which limit and when it resets). `end` also goes out as a `sendBeacon` when the tab closes.
 */
import { tr } from "@/i18n/atlas";
import {
  BEACON_BYTES_MAX,
  CALL_ERROR_MESSAGES,
  isCallErrorCode,
  type CallEnd,
  type CallErrorCode,
  type CallHandoff,
  type CallSummary,
  type CallToken,
  type ToolRequest,
  type ToolResponse,
  type Turn,
} from "./contract";

export const NETWORK_MESSAGE = tr("No connection to {app}. Check your network.");

export interface CallFailure {
  readonly ok: false;
  /** 0 when the request never got an answer. */
  readonly status: number;
  readonly code: CallErrorCode | "network" | "unknown";
  readonly message: string;
  readonly details: Record<string, unknown> | null;
}

export type CallResult<T> = { readonly ok: true; readonly data: T } | CallFailure;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function failureOf(response: Response): Promise<CallFailure> {
  let code: CallFailure["code"] = "unknown";
  let message = "";
  let details: Record<string, unknown> | null = null;
  try {
    const body: unknown = await response.json();
    const error = isRecord(body) && isRecord(body.error) ? body.error : null;
    if (error !== null) {
      if (isCallErrorCode(error.code)) code = error.code;
      if (typeof error.message === "string") message = error.message;
      if (isRecord(error.details)) details = error.details;
    }
  } catch {
    // Not JSON (a proxy page): fall back on the status.
  }
  if (code === "unknown") {
    if (response.status === 503) code = "voice_offline";
    else if (response.status === 401) code = "unauthenticated";
  }
  if (message === "")
    message =
      code === "unknown"
        ? tr("Error {status}.", { status: response.status })
        : CALL_ERROR_MESSAGES[code];
  return { ok: false, status: response.status, code, message, details };
}

const networkFailure = (): CallFailure => ({
  ok: false,
  status: 0,
  code: "network",
  message: NETWORK_MESSAGE,
  details: null,
});

async function callJson<T>(
  path: string,
  init: { method: "GET" | "POST"; json?: unknown; keepalive?: boolean },
): Promise<CallResult<T>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: init.method,
      credentials: "same-origin",
      cache: "no-store",
      keepalive: init.keepalive ?? false,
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
      details: null,
    };
  }
}

/** What the call session needs from the server. An interface so tests can answer in memory. */
export interface CallApi {
  token(callId?: string): Promise<CallResult<CallToken>>;
  tool(request: ToolRequest): Promise<CallResult<ToolResponse>>;
  handoff(id: string): Promise<CallResult<CallHandoff>>;
  transcript(
    callId: string,
    turns: readonly Turn[],
    keepalive?: boolean,
  ): Promise<CallResult<{ stored: number; ignored: number; truncated: boolean }>>;
  end(body: CallEnd): Promise<CallResult<{ call: CallSummary; already_ended: boolean }>>;
  /** Fire and forget, for a closing tab. `false` when the browser refused to queue it. */
  beacon(path: "/api/atlas/call/end" | "/api/atlas/call/transcript", body: unknown): boolean;
}

export const byteLength = (value: unknown): number =>
  new TextEncoder().encode(JSON.stringify(value)).length;

export const httpCallApi: CallApi = {
  token: (callId) =>
    callJson<CallToken>("/api/atlas/call/token", {
      method: "POST",
      json: callId === undefined ? {} : { call_id: callId },
    }),
  tool: (request) =>
    callJson<ToolResponse>("/api/atlas/call/tool", { method: "POST", json: request }),
  handoff: (id) =>
    callJson<CallHandoff>(`/api/atlas/call/handoff/${encodeURIComponent(id)}`, { method: "GET" }),
  transcript: (callId, turns, keepalive) =>
    callJson("/api/atlas/call/transcript", {
      method: "POST",
      keepalive: keepalive ?? false,
      json: { call_id: callId, client_now: new Date().toISOString(), turns },
    }),
  end: (body) => callJson("/api/atlas/call/end", { method: "POST", json: body, keepalive: true }),
  beacon: (path, body) => {
    if (byteLength(body) > BEACON_BYTES_MAX) return false;
    const blob = new Blob([JSON.stringify(body)], { type: "application/json" });
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      try {
        if (navigator.sendBeacon(path, blob)) return true;
      } catch {
        // Fall through to a keepalive fetch.
      }
    }
    try {
      void fetch(path, {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }).catch(() => undefined);
      return true;
    } catch {
      return false;
    }
  },
};
