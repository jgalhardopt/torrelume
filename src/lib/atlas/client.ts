/**
 * The Hermes API client for Atlas (ADR-0025).
 *
 * Server-only: it holds `ATLAS_API_KEY`. Not re-exported from `./index` (that barrel is shared);
 * import it as `@/lib/atlas/client`.
 *
 * Env, read lazily on each call (so a build without it never throws):
 *  - `ATLAS_API_URL`          e.g. http://atlas.internal:8642 (a private address)
 *  - `ATLAS_API_KEY`          bearer key of the atlas profile's `api_server` adapter
 *  - `ATLAS_CHAT_TIMEOUT_MS`  whole-turn budget of one chat stream, default 300000
 *  - `ATLAS_SESSION_KEY`      optional, sent as `X-Hermes-Session-Key` on the chat stream (memory scope)
 *
 * Errors are typed and never carry the key, the Authorization header or Hermes' response text:
 *  - `AtlasMisconfigured` — env missing or invalid, or Hermes answered 401/403;
 *  - `AtlasOffline`       — connection refused, DNS, the 5 s connect timeout, a caller timeout, or 5xx;
 *  - `AtlasNotFound`      — 404 (unknown session or run);
 *  - `AtlasRejected`      — any other 4xx, with its status.
 * A caller's own abort (not a timeout) is rethrown untouched, so a closed tab is not "offline".
 */
import "server-only";

import { DEMO_MODE, DEMO_SUPABASE_URL } from "../demo/flag";
import { TORRELUME_SESSION_SOURCE } from "./chat-contract";
import { torrelumeTitle } from "./chat-map";
import {
  hermesMessageListSchema,
  hermesSessionListSchema,
  sessionFromResponse,
  type HermesSession,
} from "./hermes-schemas";

export * from "./hermes-schemas";

/* ----------------------------------------------------------------------------------------------
 * Errors
 * -------------------------------------------------------------------------------------------- */

export type AtlasErrorKind = "offline" | "misconfigured" | "not_found" | "rejected";

export class AtlasError extends Error {
  readonly kind: AtlasErrorKind;
  /** Upstream HTTP status, when there was a response. */
  readonly status?: number;

  constructor(kind: AtlasErrorKind, message: string, status?: number) {
    super(message);
    this.name = new.target.name;
    this.kind = kind;
    if (status !== undefined) this.status = status;
  }
}

export class AtlasOffline extends AtlasError {
  constructor(message = "Atlas API unreachable", status?: number) {
    super("offline", message, status);
  }
}

export class AtlasMisconfigured extends AtlasError {
  constructor(message = "Atlas API misconfigured", status?: number) {
    super("misconfigured", message, status);
  }
}

export class AtlasNotFound extends AtlasError {
  constructor(message = "Atlas resource not found", status = 404) {
    super("not_found", message, status);
  }
}

export class AtlasRejected extends AtlasError {
  constructor(status: number, message = `Atlas API rejected the request (${status})`) {
    super("rejected", message, status);
  }
}

export const isAtlasError = (value: unknown): value is AtlasError => value instanceof AtlasError;

/* ----------------------------------------------------------------------------------------------
 * Config
 * -------------------------------------------------------------------------------------------- */

export const DEFAULT_CHAT_TIMEOUT_MS = 300_000;
export const CONNECT_TIMEOUT_MS = 5_000;
/** Budget for the small JSON calls (sessions, stop, approval), body included. */
export const REQUEST_TIMEOUT_MS = 15_000;

export interface AtlasConfig {
  /** Base URL without a trailing slash. */
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly chatTimeoutMs: number;
  readonly sessionKey?: string;
}

/** Reads and checks the env. Throws `AtlasMisconfigured` (naming the variable, never its value). */
export function readAtlasConfig(
  env: Record<string, string | undefined> = process.env,
): AtlasConfig {
  if (DEMO_MODE) {
    return { baseUrl: DEMO_SUPABASE_URL, apiKey: "demo", chatTimeoutMs: DEFAULT_CHAT_TIMEOUT_MS };
  }
  const rawUrl = env.ATLAS_API_URL?.trim() ?? "";
  const apiKey = env.ATLAS_API_KEY?.trim() ?? "";
  if (rawUrl === "") throw new AtlasMisconfigured("ATLAS_API_URL is not set");
  if (apiKey === "") throw new AtlasMisconfigured("ATLAS_API_KEY is not set");

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new AtlasMisconfigured("ATLAS_API_URL is not a URL");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new AtlasMisconfigured("ATLAS_API_URL must be http(s)");
  }

  const rawTimeout = env.ATLAS_CHAT_TIMEOUT_MS?.trim();
  const timeout =
    rawTimeout === undefined || rawTimeout === "" ? DEFAULT_CHAT_TIMEOUT_MS : Number(rawTimeout);
  const chatTimeoutMs =
    Number.isInteger(timeout) && timeout >= 10_000 && timeout <= 3_600_000
      ? timeout
      : DEFAULT_CHAT_TIMEOUT_MS;

  const sessionKey = env.ATLAS_SESSION_KEY?.trim();
  return {
    baseUrl: `${url.origin}${url.pathname.replace(/\/+$/, "")}`,
    apiKey,
    chatTimeoutMs,
    ...(sessionKey !== undefined && sessionKey !== "" && !/[\r\n]/.test(sessionKey)
      ? { sessionKey }
      : {}),
  };
}

/* ----------------------------------------------------------------------------------------------
 * Transport
 * -------------------------------------------------------------------------------------------- */

export interface AtlasClientOptions {
  /** Injected transport (tests); defaults to the platform `fetch`. */
  readonly fetch?: typeof fetch;
  /** Injected config (tests); defaults to `readAtlasConfig()`. */
  readonly config?: AtlasConfig;
}

export interface AtlasFetchInit {
  readonly method?: "GET" | "POST" | "PATCH" | "DELETE";
  /** Serialised as JSON. */
  readonly json?: unknown;
  readonly headers?: Record<string, string>;
  /** Caller's signal: an abort is rethrown as is; a `TimeoutError` becomes `AtlasOffline`. */
  readonly signal?: AbortSignal;
  /** How long to wait for the response headers. Default 5 s. */
  readonly connectTimeoutMs?: number;
}

/** The demo's Atlas, in this process (`src/lib/demo/atlas.ts`). */
const demoAtlas: typeof fetch = async (input, init) =>
  (await import("../demo/atlas")).demoAtlasFetch(input, init);

const isTimeout = (reason: unknown): boolean =>
  reason instanceof Error ? reason.name === "TimeoutError" : false;

/** Drains and discards a body we will not read (frees the socket). */
const discard = (response: Response): void => {
  response.body?.cancel().catch(() => undefined);
};

/**
 * `fetch(ATLAS_API_URL + path)` with the bearer key, a connect timeout that stops counting once the
 * headers arrive (so a long stream is not cut), and the error mapping above. Returns the response
 * only when it is 2xx.
 */
export async function atlasFetch(
  path: string,
  init: AtlasFetchInit = {},
  options: AtlasClientOptions = {},
): Promise<Response> {
  if (!path.startsWith("/")) throw new Error("atlasFetch path must start with /");
  const config = options.config ?? readAtlasConfig();
  const doFetch = options.fetch ?? (DEMO_MODE ? demoAtlas : fetch);

  const connect = new AbortController();
  const connectTimeout = init.connectTimeoutMs ?? CONNECT_TIMEOUT_MS;
  const timer = setTimeout(
    () => connect.abort(new DOMException("Atlas connect timeout", "TimeoutError")),
    connectTimeout,
  );
  const signal =
    init.signal === undefined ? connect.signal : AbortSignal.any([init.signal, connect.signal]);

  const headers: Record<string, string> = {
    accept: "application/json",
    ...init.headers,
    authorization: `Bearer ${config.apiKey}`,
  };
  if (init.json !== undefined) headers["content-type"] = "application/json";

  let response: Response;
  try {
    response = await doFetch(`${config.baseUrl}${path}`, {
      method: init.method ?? "GET",
      headers,
      ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : {}),
      signal,
      cache: "no-store",
      redirect: "error",
    });
  } catch {
    if (init.signal?.aborted === true && !isTimeout(init.signal.reason)) throw init.signal.reason;
    // Refused, DNS, reset, connect timeout, caller timeout: the cause is not forwarded (it can
    // name the host); the route says "Atlas offline".
    throw new AtlasOffline(
      connect.signal.aborted || isTimeout(init.signal?.reason)
        ? "Atlas API timed out"
        : "Atlas API unreachable",
    );
  } finally {
    clearTimeout(timer);
  }

  if (response.ok) return response;

  discard(response);
  const { status } = response;
  if (status === 401 || status === 403)
    throw new AtlasMisconfigured(`Atlas API refused the key (${status})`, status);
  if (status === 404) throw new AtlasNotFound();
  if (status >= 500) throw new AtlasOffline(`Atlas API error (${status})`, status);
  throw new AtlasRejected(status);
}

/**
 * `atlasFetch` + JSON body, under one whole-request budget. `lenient` (calls whose answer we do not
 * need: delete, rename, stop, approval) turns a 2xx body that is not JSON into `null`.
 */
async function atlasJson(
  path: string,
  init: AtlasFetchInit & { readonly lenient?: boolean },
  options: AtlasClientOptions,
): Promise<unknown> {
  const budget = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  const signal = init.signal === undefined ? budget : AbortSignal.any([init.signal, budget]);
  const { lenient, ...fetchInit } = init;
  const response = await atlasFetch(path, { ...fetchInit, signal }, options);
  try {
    const text = await response.text();
    return text.trim() === "" ? null : (JSON.parse(text) as unknown);
  } catch (error) {
    if (init.signal?.aborted === true && !isTimeout(init.signal.reason)) throw init.signal.reason;
    if (budget.aborted) throw new AtlasOffline("Atlas API timed out");
    if (lenient === true && error instanceof SyntaxError) return null;
    // A 2xx with a body that is not JSON: treat like a broken upstream.
    throw new AtlasOffline(
      error instanceof SyntaxError ? "Atlas API sent invalid JSON" : "Atlas API read failed",
    );
  }
}

const seg = (id: string): string => encodeURIComponent(id);

/* ----------------------------------------------------------------------------------------------
 * The Hermes endpoints this client uses
 * -------------------------------------------------------------------------------------------- */

/** `POST /api/sessions` with source `api_server` and the `torrelume · ` title prefix. */
export async function createAtlasSession(
  title: string,
  options: AtlasClientOptions = {},
): Promise<HermesSession> {
  const body = await atlasJson(
    "/api/sessions",
    { method: "POST", json: { title: torrelumeTitle(title), source: TORRELUME_SESSION_SOURCE } },
    options,
  );
  const session = sessionFromResponse(body);
  if (session !== null) return session;
  throw new AtlasOffline("Atlas API sent an unexpected session shape");
}

export interface ListAtlasSessionsParams {
  readonly limit: number;
  readonly offset: number;
}

/** `GET /api/sessions?source=api_server` — raw rows (filter with `toTorrelumeSessions`). */
export async function listAtlasSessions(
  params: ListAtlasSessionsParams,
  options: AtlasClientOptions = {},
): Promise<{ items: unknown[]; hasMore: boolean }> {
  const query = new URLSearchParams({
    limit: String(params.limit),
    offset: String(params.offset),
    source: TORRELUME_SESSION_SOURCE,
  });
  const body = await atlasJson(`/api/sessions?${query.toString()}`, { method: "GET" }, options);
  const parsed = hermesSessionListSchema.safeParse(body);
  if (!parsed.success) throw new AtlasOffline("Atlas API sent an unexpected list shape");
  const items = parsed.data.data;
  return { items, hasMore: parsed.data.has_more ?? items.length >= params.limit };
}

/**
 * `GET /api/sessions/{id}/messages` with `order=latest` — raw rows (map with `toAtlasMessages`).
 * Hermes counts `offset` back from the newest row and returns each page oldest-first (checked live
 * 2026-12-08: latest/limit 1/offset 1 = the row before the newest). Page 0 is the newest page.
 */
export async function getAtlasMessages(
  sessionId: string,
  params: ListAtlasSessionsParams,
  options: AtlasClientOptions = {},
): Promise<{ items: unknown[]; hasMore: boolean }> {
  const query = new URLSearchParams({
    limit: String(params.limit),
    offset: String(params.offset),
    order: "latest",
  });
  const body = await atlasJson(
    `/api/sessions/${seg(sessionId)}/messages?${query.toString()}`,
    { method: "GET" },
    options,
  );
  const parsed = hermesMessageListSchema.safeParse(body);
  if (!parsed.success) throw new AtlasOffline("Atlas API sent an unexpected message list shape");
  const items = parsed.data.data;
  const returned = parsed.data.pagination?.returned ?? items.length;
  return { items, hasMore: returned >= params.limit };
}

/** `PATCH /api/sessions/{id}` with the prefixed title. Returns the session when Hermes echoes it. */
export async function renameAtlasSession(
  sessionId: string,
  title: string,
  options: AtlasClientOptions = {},
): Promise<HermesSession | null> {
  const body = await atlasJson(
    `/api/sessions/${seg(sessionId)}`,
    { method: "PATCH", json: { title: torrelumeTitle(title) }, lenient: true },
    options,
  );
  return sessionFromResponse(body);
}

/** `DELETE /api/sessions/{id}`. */
export async function deleteAtlasSession(
  sessionId: string,
  options: AtlasClientOptions = {},
): Promise<void> {
  await atlasJson(`/api/sessions/${seg(sessionId)}`, { method: "DELETE", lenient: true }, options);
}

/**
 * `POST /api/sessions/{id}/chat/stream` — resolves once the headers are in (5 s connect budget),
 * with the raw SSE body; read it with `parseHermesSSE`. `signal` must stay alive for the whole
 * stream: aborting it cuts the upstream connection.
 */
export async function openAtlasChatStream(
  sessionId: string,
  message: string,
  init: { readonly signal?: AbortSignal } = {},
  options: AtlasClientOptions = {},
): Promise<ReadableStream<Uint8Array>> {
  const config = options.config ?? readAtlasConfig();
  const response = await atlasFetch(
    `/api/sessions/${seg(sessionId)}/chat/stream`,
    {
      method: "POST",
      json: { message },
      headers: {
        accept: "text/event-stream",
        ...(config.sessionKey !== undefined ? { "x-hermes-session-key": config.sessionKey } : {}),
      },
      ...(init.signal !== undefined ? { signal: init.signal } : {}),
    },
    { ...options, config },
  );
  if (response.body === null) throw new AtlasOffline("Atlas API sent an empty stream");
  return response.body;
}

/** `POST /v1/runs/{run_id}/stop`. */
export async function stopAtlasRun(runId: string, options: AtlasClientOptions = {}): Promise<void> {
  await atlasJson(`/v1/runs/${seg(runId)}/stop`, { method: "POST", lenient: true }, options);
}

/** `POST /v1/runs/{run_id}/approval` — torrelume only ever sends `once` or `deny`. */
export async function answerAtlasApproval(
  runId: string,
  answer: { readonly choice: "once" | "deny"; readonly request_id?: string },
  options: AtlasClientOptions = {},
): Promise<void> {
  await atlasJson(
    `/v1/runs/${seg(runId)}/approval`,
    {
      method: "POST",
      lenient: true,
      json: {
        choice: answer.choice,
        ...(answer.request_id !== undefined ? { request_id: answer.request_id } : {}),
      },
    },
    options,
  );
}
