/**
 * Test doubles for the call view: a fake Live API socket, a fake audio engine and the
 * `/api/atlas/call/*` routes answered in memory (docs/02 §11 shapes).
 */
import { vi } from "vitest";

import type { CallApi, CallResult } from "@/components/atlas/call/api";
import type { AudioEngine, AudioEvents } from "@/components/atlas/call/audio";
import type {
  CallEnd,
  CallHandoff,
  CallToken,
  ToolRequest,
  ToolResponse,
  Turn,
} from "@/components/atlas/call/contract";
import type { SocketLike } from "@/components/atlas/call/session";

export const CALL_ID = "11111111-1111-4111-8111-111111111111";

export class FakeSocket implements SocketLike {
  static all: FakeSocket[] = [];
  static last(): FakeSocket {
    const last = FakeSocket.all.at(-1);
    if (last === undefined) throw new Error("no socket opened");
    return last;
  }

  readyState = 0;
  binaryType = "blob";
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  readonly sent: Record<string, unknown>[] = [];
  readonly raw: string[] = [];
  closedByClient: { code?: number } | null = null;

  constructor(readonly url: string) {
    FakeSocket.all.push(this);
  }

  send(data: string): void {
    if (this.readyState !== 1) throw new Error("send on a socket that is not open");
    this.raw.push(data);
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(code?: number): void {
    if (this.readyState >= 2) return;
    this.closedByClient = code === undefined ? {} : { code };
    this.readyState = 3;
    // Browsers fire `close` asynchronously.
    queueMicrotask(() => this.onclose?.({ code: code ?? 1005, reason: "" }));
  }

  /* server side */
  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }
  receive(message: unknown): void {
    this.onmessage?.({ data: new TextEncoder().encode(JSON.stringify(message)).buffer });
  }
  setupComplete(): void {
    this.receive({ setupComplete: {} });
  }
  /** Open + setupComplete, the usual handshake. */
  handshake(): void {
    this.open();
    this.setupComplete();
  }
  serverClose(code: number, reason = ""): void {
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }

  /** Messages of one kind (`setup`, `clientContent`, `toolResponse`, `realtimeInput`). */
  of(kind: string): Record<string, unknown>[] {
    return this.sent
      .filter((message) => kind in message)
      .map((message) => message[kind] as Record<string, unknown>);
  }
  /** The function responses this socket carried, flattened. */
  toolResponses(): { id?: string; name: string; response: Record<string, unknown> }[] {
    return this.of("toolResponse").flatMap(
      (message) =>
        message.functionResponses as {
          id?: string;
          name: string;
          response: Record<string, unknown>;
        }[],
    );
  }
}

export interface FakeAudio extends AudioEngine {
  events: AudioEvents | null;
  readonly played: ArrayBuffer[];
  flushes: number;
  stopped: boolean;
  failWith: Error | null;
}

export function fakeAudio(): FakeAudio {
  const audio: FakeAudio = {
    events: null,
    played: [],
    flushes: 0,
    stopped: false,
    failWith: null,
    start: async (events) => {
      if (audio.failWith !== null) throw audio.failWith;
      audio.events = events;
    },
    play: (pcm) => {
      audio.played.push(pcm);
    },
    flush: () => {
      audio.flushes += 1;
    },
    resume: () => undefined,
    stop: () => {
      audio.stopped = true;
    },
  };
  return audio;
}

export function callToken(overrides: Partial<CallToken> = {}, now = Date.now()): CallToken {
  return {
    call_id: CALL_ID,
    created: true,
    token: `auth_tokens/tok-${Math.random().toString(36).slice(2, 8)}`,
    new_session_expires_at: new Date(now + 60_000).toISOString(),
    expires_at: new Date(now + 35 * 60_000).toISOString(),
    model: "gemini-4-live",
    limits: {
      call_minutes: 30,
      day_minutes: 120,
      month_eur: 30,
      call_ends_at: new Date(now + 30 * 60_000).toISOString(),
      day_seconds_left: 5400,
      month_eur_left: 29,
    },
    ...overrides,
  };
}

export const ok = <T>(data: T): CallResult<T> => ({ ok: true, data });

export const fail = (
  status: number,
  code: string,
  message: string,
  details: Record<string, unknown> | null = null,
): CallResult<never> =>
  ({ ok: false, status, code, message, details }) as unknown as CallResult<never>;

export interface FakeApi extends CallApi {
  readonly tokenCalls: (string | undefined)[];
  readonly toolCalls: ToolRequest[];
  readonly handoffCalls: string[];
  readonly transcriptCalls: { callId: string; turns: readonly Turn[] }[];
  readonly endCalls: CallEnd[];
  readonly beacons: { path: string; body: unknown }[];
  /** Queue answers; when empty, defaults apply. */
  tokenAnswers: CallResult<CallToken>[];
  toolAnswer: (
    request: ToolRequest,
  ) => Promise<CallResult<ToolResponse>> | CallResult<ToolResponse>;
  handoffAnswers: CallResult<CallHandoff>[];
}

export function fakeApi(): FakeApi {
  const api: FakeApi = {
    tokenCalls: [],
    toolCalls: [],
    handoffCalls: [],
    transcriptCalls: [],
    endCalls: [],
    beacons: [],
    tokenAnswers: [],
    handoffAnswers: [],
    toolAnswer: (request) => ok({ tool: request.tool, outcome: "result", result: { ok: true } }),
    token: vi.fn(async (callId?: string) => {
      api.tokenCalls.push(callId);
      return api.tokenAnswers.shift() ?? ok(callToken({ created: callId === undefined }));
    }),
    tool: vi.fn(async (request: ToolRequest) => {
      api.toolCalls.push(request);
      return api.toolAnswer(request);
    }),
    handoff: vi.fn(async (id: string) => {
      api.handoffCalls.push(id);
      return (
        api.handoffAnswers.shift() ??
        ok<CallHandoff>({
          id,
          call_id: CALL_ID,
          kind: "perguntar",
          status: "running",
          started_at: new Date().toISOString(),
          finished_at: null,
          result: null,
          error: null,
          prompt: null,
        })
      );
    }),
    transcript: vi.fn(async (callId: string, turns: readonly Turn[]) => {
      api.transcriptCalls.push({ callId, turns });
      return ok({ stored: turns.length, ignored: 0, truncated: false });
    }),
    end: vi.fn(async (body: CallEnd) => {
      api.endCalls.push(body);
      return ok({
        call: {
          id: body.call_id,
          started_at: new Date().toISOString(),
          ended_at: new Date().toISOString(),
          seconds: 125,
          cost_eur: 0.04,
          cost_estimated: false,
          end_reason: body.end_reason,
        },
        already_ended: false,
      });
    }),
    beacon: vi.fn((path: string, body: unknown) => {
      api.beacons.push({ path, body });
      return true;
    }),
  };
  return api;
}

export function handoff(id: string, patch: Partial<CallHandoff>): CallResult<CallHandoff> {
  return ok({
    id,
    call_id: CALL_ID,
    kind: "perguntar",
    status: "running",
    started_at: new Date().toISOString(),
    finished_at: null,
    result: null,
    error: null,
    prompt: null,
    ...patch,
  });
}

/** Lets pending promises and queued microtasks run (fake timers do not touch microtasks). */
export async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}
