// @vitest-environment node
/**
 * The schemas and mappers against what Hermes really sent
 * (`__fixtures__/hermes-probe.ts`). The reasoning placeholder is the sentinel: it must never reach
 * the browser.
 */
import { describe, expect, it, vi } from "vitest";

import {
  PROBE_MESSAGES,
  PROBE_SESSIONS,
  PROBE_STREAM,
  REASONING_PLACEHOLDER,
} from "./__fixtures__/hermes-probe";
import { decodeChatEvent, type AtlasChatEvent } from "./chat-contract";
import { toAtlasMessages, toChatEvent, toTorrelumeSessions } from "./chat-map";
import { proxyChatStream } from "./chat-stream";
import { getAtlasMessages, listAtlasSessions, type AtlasConfig } from "./client";
import { parseHermesEvent } from "./hermes-schemas";
import { parseSSE } from "./sse";

const SESSION = "api_1700000002_a1b2c3d5";
const RUN = "run_00112233445566778899aabbccddeeff";
const MESSAGE = "msg_ffeeddccbbaa99887766554433221100";

const config: AtlasConfig = {
  baseUrl: "http://atlas.test:8642",
  apiKey: "k".repeat(64),
  chatTimeoutMs: 1000,
};

function bodyOf(text: string): ReadableStream<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      // Two chunks, split mid-frame, as a real socket would.
      const cut = Math.floor(bytes.length / 2);
      controller.enqueue(bytes.slice(0, cut));
      controller.enqueue(bytes.slice(cut));
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>) {
  const frames = [];
  for await (const frame of parseSSE(stream)) frames.push(frame);
  return frames;
}

describe("the live stream probe", () => {
  it("has the event sequence the client expects", async () => {
    const frames = await collect(bodyOf(PROBE_STREAM));
    expect(frames.map((frame) => frame.event)).toEqual([
      "run.started",
      "message.started",
      "assistant.delta",
      "assistant.completed",
      "run.completed",
      "done",
    ]);
    // Every frame is known to the parser (nothing would be logged as dropped).
    expect(frames.map((frame) => parseHermesEvent(frame).kind)).not.toContain("unknown");
  });

  it("maps to run, delta and done only", async () => {
    const frames = await collect(bodyOf(PROBE_STREAM));
    let runId: string | null = null;
    const out: AtlasChatEvent[] = [];
    for (const frame of frames) {
      const parsed = parseHermesEvent(frame);
      const event = toChatEvent(parsed, { runId });
      if (event?.type === "run") runId = event.run_id;
      if (event !== null) out.push(event);
    }
    expect(out).toEqual([
      { type: "run", run_id: RUN },
      { type: "delta", text: "ok", message_id: MESSAGE },
      { type: "done", status: "completed" },
      // Hermes' trailing `done` maps too; the proxy has already closed by then.
      { type: "done", status: "completed" },
    ]);
  });

  it("goes through the proxy with one terminal event and no reasoning", async () => {
    const stopRun = vi.fn(async () => undefined);
    const stream = proxyChatStream({
      upstream: bodyOf(PROBE_STREAM),
      abortUpstream: () => undefined,
      stopRun,
      timeoutMs: 60_000,
      initial: [{ type: "session", id: SESSION, title: "probe (delete me)", created: true }],
    });
    const raw = await new Response(stream).text();
    expect(raw).not.toContain(REASONING_PLACEHOLDER);
    expect(raw).not.toContain("reasoning");
    expect(raw).not.toContain("usage");

    const events = (await collect(bodyOf(raw)))
      .map((frame) => decodeChatEvent(frame))
      .filter((event) => event !== null);
    expect(events.map((event) => event.type)).toEqual(["session", "run", "delta", "done"]);
    expect(stopRun).not.toHaveBeenCalled();
  });
});

describe("the live messages probe", () => {
  it("keeps the user and assistant turns, drops session_meta and every reasoning field", () => {
    const out = toAtlasMessages(PROBE_MESSAGES.data);
    expect(out).toEqual([
      {
        id: "876",
        role: "user",
        content:
          "Teste técnico do torrelume: responde apenas com a palavra ok, sem usar ferramentas.",
        created_at: new Date(1796686385914.903).toISOString(),
      },
      {
        id: "877",
        role: "assistant",
        content: "ok",
        created_at: new Date(1796686389611.2738).toISOString(),
      },
    ]);
    expect(JSON.stringify(out)).not.toContain(REASONING_PLACEHOLDER);
  });

  it("reads `pagination` for has_more (a short page means no more)", async () => {
    const fetch = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      Response.json(PROBE_MESSAGES),
    );
    const short = await getAtlasMessages(SESSION, { limit: 10, offset: 0 }, { fetch, config });
    expect(short.items).toHaveLength(3);
    expect(short.hasMore).toBe(false);
    const full = await getAtlasMessages(SESSION, { limit: 3, offset: 0 }, { fetch, config });
    expect(full.hasMore).toBe(true);
  });
});

describe("the live sessions probe", () => {
  it("maps the torrelume session with epoch-second times", async () => {
    expect(toTorrelumeSessions(PROBE_SESSIONS.data)).toEqual([
      {
        id: SESSION,
        title: "probe (delete me)",
        created_at: new Date(1796686385646.2193).toISOString(),
        updated_at: new Date(1796686389699.3911).toISOString(),
        message_count: 3,
      },
    ]);
    const fetch = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) =>
      Response.json(PROBE_SESSIONS),
    );
    const page = await listAtlasSessions({ limit: 2, offset: 0 }, { fetch, config });
    expect(page).toEqual({ items: PROBE_SESSIONS.data, hasMore: false });
  });
});
