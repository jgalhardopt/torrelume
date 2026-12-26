/**
 * Shared fixtures for the `/api/atlas/*` route tests: a fake Hermes behind a stubbed
 * global `fetch`, request builders that carry a fresh OTP mark, and an SSE reader.
 * Nothing here talks to a network.
 */
import { vi } from "vitest";

import { decodeChatEvent, type AtlasChatEvent } from "@/lib/atlas/chat-contract";
import { parseSSE } from "@/lib/atlas/sse";
import { OTP_COOKIE_NAME } from "@/lib/supabase/routing";

export const ATLAS_URL = "http://atlas.test:8642";
export const ATLAS_KEY = "k".repeat(64);
export const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@torrelume.test" };

export function stubAtlasEnv(): void {
  vi.stubEnv("ATLAS_API_URL", ATLAS_URL);
  vi.stubEnv("ATLAS_API_KEY", ATLAS_KEY);
  vi.stubEnv("ATLAS_CHAT_TIMEOUT_MS", "");
  vi.stubEnv("ATLAS_SESSION_KEY", "");
}

export interface UpstreamCall {
  readonly method: string;
  readonly path: string;
  readonly url: URL;
  readonly body: unknown;
  readonly headers: Headers;
}

/** Stubs global `fetch`; `respond` sees each upstream call. Returns the call log. */
export function fakeHermes(
  respond: (call: UpstreamCall, init: RequestInit) => Response | Promise<Response>,
) {
  const calls: UpstreamCall[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const raw = typeof init.body === "string" ? init.body : undefined;
    const call: UpstreamCall = {
      method: init.method ?? "GET",
      path: url.pathname,
      url,
      body: raw === undefined ? undefined : (JSON.parse(raw) as unknown),
      headers: new Headers(init.headers),
    };
    calls.push(call);
    return respond(call, init);
  });
  vi.stubGlobal("fetch", fn);
  return { calls, fn };
}

export const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** An SSE body from `[event, data]` pairs; `hang` keeps it open after the last frame. */
export function sseBody(
  frames: readonly (readonly [string, unknown])[],
  options: { hang?: boolean; signal?: AbortSignal | null } = {},
): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(enc.encode(": keep-alive\n\n"));
      for (const [event, data] of frames) {
        controller.enqueue(
          enc.encode(
            `event: ${event}\ndata: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`,
          ),
        );
      }
      if (options.hang !== true) controller.close();
      options.signal?.addEventListener("abort", () => {
        try {
          controller.error(new DOMException("aborted", "AbortError"));
        } catch {
          // already closed
        }
      });
    },
  });
}

export function atlasRequest(
  path: string,
  init: {
    method?: string;
    body?: unknown;
    headers?: Record<string, string>;
    signal?: AbortSignal;
    otpAt?: number | null;
  } = {},
): Request {
  const otpAt = init.otpAt === undefined ? Date.now() : init.otpAt;
  const headers: Record<string, string> = {
    ...(otpAt === null ? {} : { cookie: `sb-x=1; ${OTP_COOKIE_NAME}=${otpAt}` }),
    ...(init.body !== undefined ? { "content-type": "application/json" } : {}),
    ...init.headers,
  };
  return new Request(`http://localhost${path}`, {
    method: init.method ?? "GET",
    headers,
    ...(init.body !== undefined
      ? { body: typeof init.body === "string" ? init.body : JSON.stringify(init.body) }
      : {}),
    ...(init.signal !== undefined ? { signal: init.signal } : {}),
  });
}

/** Reads a chat SSE response to its end. */
export async function readChatEvents(
  response: Response,
): Promise<{ events: AtlasChatEvent[]; raw: string }> {
  const [a, b] = response.body!.tee();
  const rawPromise = new Response(b).text();
  const events: AtlasChatEvent[] = [];
  for await (const frame of parseSSE(a)) {
    const event = decodeChatEvent(frame);
    if (event !== null) events.push(event);
  }
  return { events, raw: await rawPromise };
}

export const params = <T extends Record<string, string>>(value: T) => ({
  params: Promise.resolve(value),
});
