// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { sseBody } from "@/test/atlas";

import { decodeChatEvent, type AtlasChatEvent } from "./chat-contract";
import { proxyChatStream, type ChatProxyOptions } from "./chat-stream";
import { parseSSE } from "./sse";

async function eventsOf(stream: ReadableStream<Uint8Array>): Promise<AtlasChatEvent[]> {
  const out: AtlasChatEvent[] = [];
  for await (const frame of parseSSE(stream)) {
    const event = decodeChatEvent(frame);
    if (event !== null) out.push(event);
  }
  return out;
}

function setup(upstream: ReadableStream<Uint8Array>, extra: Partial<ChatProxyOptions> = {}) {
  const stopRun = vi.fn(async (_runId: string) => undefined);
  const abortUpstream = vi.fn();
  const stream = proxyChatStream({ upstream, abortUpstream, stopRun, timeoutMs: 60_000, ...extra });
  return { stream, stopRun, abortUpstream };
}

describe("proxyChatStream", () => {
  it("sends the initial frames first and closes after the terminal event without stopping", async () => {
    const { stream, stopRun, abortUpstream } = setup(
      sseBody(
        [
          ["run.started", { run_id: "r1" }],
          ["run.completed", {}],
          ["assistant.delta", { delta: "late" }],
        ],
        { hang: true },
      ),
      { initial: [{ type: "session", id: "s1", title: null, created: false }] },
    );
    expect(await eventsOf(stream)).toEqual([
      { type: "session", id: "s1", title: null, created: false },
      { type: "run", run_id: "r1" },
      { type: "done", status: "completed" },
    ]);
    expect(stopRun).not.toHaveBeenCalled();
    expect(abortUpstream).toHaveBeenCalled();
  });

  it("ends with stream_ended and stops the run when Hermes closes mid-turn", async () => {
    const { stream, stopRun } = setup(
      sseBody([
        ["run.started", { run_id: "r2" }],
        ["assistant.delta", { delta: "a" }],
      ]),
    );
    const events = await eventsOf(stream);
    expect(events.at(-1)).toMatchObject({ type: "error", code: "stream_ended" });
    expect(stopRun).toHaveBeenCalledWith("r2");
  });

  it("ends with stream_ended when the upstream connection errors", async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode('event: run.started\ndata: {"run_id":"r3"}\n\n'),
        );
        setTimeout(() => controller.error(new TypeError("socket hang up")), 5);
      },
    });
    const { stream, stopRun } = setup(broken);
    const events = await eventsOf(stream);
    expect(events.at(-1)).toMatchObject({ type: "error", code: "stream_ended" });
    expect(stopRun).toHaveBeenCalledTimes(1);
  });

  it("times out the whole turn: stop upstream, then error timeout", async () => {
    const { stream, stopRun, abortUpstream } = setup(
      sseBody([["run.started", { run_id: "r4" }]], { hang: true }),
      {
        timeoutMs: 30,
      },
    );
    const events = await eventsOf(stream);
    expect(events.at(-1)).toEqual({
      type: "error",
      code: "timeout",
      message: "O Atlas demorou demasiado. Parei o pedido.",
    });
    expect(stopRun).toHaveBeenCalledWith("r4");
    expect(abortUpstream).toHaveBeenCalled();
  });

  it("stops once when the client aborts, and never without a run id", async () => {
    const client = new AbortController();
    const { stream, stopRun } = setup(
      sseBody([["run.started", { run_id: "r5" }]], { hang: true }),
      {
        clientSignal: client.signal,
      },
    );
    const reader = stream.getReader();
    await reader.read(); // the run frame
    client.abort();
    await reader.cancel();
    await vi.waitFor(() => expect(stopRun).toHaveBeenCalledTimes(1));

    // No run id ever arrives: the upstream is read for a short grace only, then dropped, no stop.
    const early = new AbortController();
    const second = setup(sseBody([], { hang: true }), {
      clientSignal: early.signal,
      runIdGraceMs: 20,
    });
    early.abort();
    await second.stream.getReader().read();
    await vi.waitFor(() => expect(second.abortUpstream).toHaveBeenCalled());
    expect(second.stopRun).not.toHaveBeenCalled();
  });

  it("stops the run when the client leaves before the run id arrived", async () => {
    const client = new AbortController();
    let push: (frame: string) => void = () => undefined;
    const upstream = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (frame) => controller.enqueue(new TextEncoder().encode(frame));
      },
    });
    const { stream, stopRun, abortUpstream } = setup(upstream, { clientSignal: client.signal });
    const reader = stream.getReader();
    client.abort(); // Stop pressed before Hermes' first frame was read
    expect((await reader.read()).done).toBe(true);
    expect(abortUpstream).not.toHaveBeenCalled();

    push('event: run.started\ndata: {"run_id":"r7"}\n\n');
    await vi.waitFor(() => expect(stopRun).toHaveBeenCalledWith("r7"));
    expect(stopRun).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(abortUpstream).toHaveBeenCalled());
  });

  it("stops a run whose id arrives after a client that was gone before the stream began", async () => {
    const client = new AbortController();
    client.abort();
    const { stream, stopRun, abortUpstream } = setup(
      sseBody([["run.started", { run_id: "r8" }]], { hang: true }),
      { clientSignal: client.signal },
    );
    expect((await stream.getReader().read()).done).toBe(true);
    await vi.waitFor(() => expect(stopRun).toHaveBeenCalledWith("r8"));
    expect(abortUpstream).toHaveBeenCalled();
  });

  it("clears every timer when the grace ends without a run id", async () => {
    vi.useFakeTimers();
    try {
      const client = new AbortController();
      const { stream, stopRun, abortUpstream } = setup(sseBody([], { hang: true }), {
        clientSignal: client.signal,
        runIdGraceMs: 1_000,
      });
      const reader = stream.getReader();
      client.abort();
      await reader.read();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(abortUpstream).toHaveBeenCalled();
      expect(stopRun).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends ping comments while the upstream is quiet", async () => {
    const { stream } = setup(sseBody([], { hang: true }), { keepAliveMs: 10, timeoutMs: 45 });
    const text = await new Response(stream).text();
    expect(text).toContain(": ping\n\n");
    expect(text).toContain("event: error");
  });

  it("swallows a failing stop call", async () => {
    const stopRun = vi.fn(async () => {
      throw new Error("offline");
    });
    const onLog = vi.fn();
    const stream = proxyChatStream({
      upstream: sseBody([["run.started", { run_id: "r6" }]]),
      abortUpstream: () => undefined,
      stopRun,
      timeoutMs: 60_000,
      onLog,
    });
    await eventsOf(stream);
    await vi.waitFor(() =>
      expect(onLog).toHaveBeenCalledWith("atlas.chat.stop_failed", { why: "upstream_ended" }),
    );
  });
  it("fills in a reply that Hermes sent only in assistant.completed (no empty bubble)", async () => {
    const { stream } = setup(
      sseBody([
        ["run.started", { run_id: "r1" }],
        ["message.started", { message: { id: "m1", role: "assistant" } }],
        ["assistant.completed", { message_id: "m1", content: "só no fim" }],
        ["run.completed", {}],
      ]),
    );
    expect(await eventsOf(stream)).toEqual([
      { type: "run", run_id: "r1" },
      { type: "delta", text: "só no fim", message_id: "m1" },
      { type: "done", status: "completed" },
    ]);
  });

  it("does not repeat a streamed reply when assistant.completed arrives", async () => {
    const { stream } = setup(
      sseBody([
        ["run.started", { run_id: "r1" }],
        ["assistant.delta", { message_id: "m1", delta: "ok" }],
        ["assistant.completed", { message_id: "m1", content: "ok" }],
        ["run.completed", {}],
      ]),
    );
    expect(await eventsOf(stream)).toEqual([
      { type: "run", run_id: "r1" },
      { type: "delta", text: "ok", message_id: "m1" },
      { type: "done", status: "completed" },
    ]);
  });

  it("maps the live tool frames of the recorded probe to chips without args or preview", async () => {
    const { stream } = setup(
      sseBody([
        ["run.started", { run_id: "r1" }],
        [
          "tool.started",
          { message_id: "m1", tool_name: "terminal", preview: "date", args: { command: "date" } },
        ],
        ["tool.completed", { message_id: "m1", tool_name: "terminal", preview: null, args: null }],
        ["assistant.delta", { message_id: "m1", delta: "seg 7 dez" }],
        ["run.completed", {}],
      ]),
    );
    const events = await eventsOf(stream);
    expect(events).toEqual([
      { type: "run", run_id: "r1" },
      { type: "tool", name: "terminal", status: "started" },
      { type: "tool", name: "terminal", status: "completed" },
      { type: "delta", text: "seg 7 dez", message_id: "m1" },
      { type: "done", status: "completed" },
    ]);
    expect(JSON.stringify(events)).not.toContain('date"');
  });
});
