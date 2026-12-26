// @vitest-environment node
import { describe, expect, it } from "vitest";

import { encodeSSE, encodeSSEComment, parseHermesSSE, parseSSE, type SSEMessage } from "./sse";

const enc = new TextEncoder();

/** A stream that hands out exactly these chunks (strings or raw bytes). */
function streamOf(chunks: (string | Uint8Array)[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks)
        controller.enqueue(typeof chunk === "string" ? enc.encode(chunk) : chunk);
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<SSEMessage[]> {
  const out: SSEMessage[] = [];
  for await (const message of parseSSE(stream)) out.push(message);
  return out;
}

describe("parseSSE", () => {
  it("parses Hermes frames", async () => {
    const out = await collect(
      streamOf([
        'event: run.started\ndata: {"run_id":"run_1"}\n\n',
        'event: assistant.delta\ndata: {"delta":"Olá"}\n\n',
      ]),
    );
    expect(out).toEqual([
      { event: "run.started", data: '{"run_id":"run_1"}' },
      { event: "assistant.delta", data: '{"delta":"Olá"}' },
    ]);
  });

  it("reassembles a frame split anywhere, including inside a CRLF and a multi-byte character", async () => {
    const bytes = enc.encode('event: assistant.delta\r\ndata: {"delta":"ação"}\r\n\r\n');
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < bytes.length; i += 3) chunks.push(bytes.slice(i, i + 3));
    const out = await collect(streamOf(chunks));
    expect(out).toEqual([{ event: "assistant.delta", data: '{"delta":"ação"}' }]);
  });

  it("splits a CR at the chunk edge from its LF without inventing a blank line", async () => {
    const out = await collect(streamOf(["event: a\r", "\ndata: 1\r", "\n\r", "\n"]));
    expect(out).toEqual([{ event: "a", data: "1" }]);
  });

  it("accepts bare CR line endings", async () => {
    const out = await collect(streamOf(["event: a\rdata: x\r\r"]));
    expect(out).toEqual([{ event: "a", data: "x" }]);
  });

  it("joins multi-line data with newlines and drops one leading space only", async () => {
    const out = await collect(streamOf(["data: line one\ndata:  two\ndata:three\n\n"]));
    expect(out).toEqual([{ event: "message", data: "line one\n two\nthree" }]);
  });

  it("skips keep-alive comments and events without data", async () => {
    const out = await collect(
      streamOf([": keep-alive\n\n", "event: lonely\n\n", ":\n", "event: real\ndata: {}\n\n"]),
    );
    expect(out).toEqual([{ event: "real", data: "{}" }]);
  });

  it("passes unknown event names through untouched", async () => {
    const out = await collect(streamOf(['event: brand.new\ndata: {"x":1}\n\n']));
    expect(out).toEqual([{ event: "brand.new", data: '{"x":1}' }]);
  });

  it("keeps the last id and resets the event name after each dispatch", async () => {
    const out = await collect(streamOf(["id: 7\nevent: a\ndata: 1\n\ndata: 2\n\n"]));
    expect(out).toEqual([
      { event: "a", data: "1", id: "7" },
      { event: "message", data: "2", id: "7" },
    ]);
  });

  it("drops an unfinished frame at the end of the stream", async () => {
    const out = await collect(streamOf(["event: a\ndata: 1\n\nevent: b\ndata: 2"]));
    expect(out).toEqual([{ event: "a", data: "1" }]);
  });

  it("stops quietly when the signal aborts", async () => {
    let pull = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pull += 1;
        controller.enqueue(enc.encode(`data: ${pull}\n\n`));
      },
    });
    const controller = new AbortController();
    const out: string[] = [];
    for await (const message of parseHermesSSE(endless, { signal: controller.signal })) {
      out.push(message.data);
      if (out.length === 2) controller.abort();
    }
    expect(out).toEqual(["1", "2"]);
  });

  it("round-trips through encodeSSE", async () => {
    const frame =
      encodeSSE("delta", '{"text":"a\\nb"}') + encodeSSEComment() + encodeSSE("x", "one\ntwo");
    const out = await collect(streamOf([frame]));
    expect(out).toEqual([
      { event: "delta", data: '{"text":"a\\nb"}' },
      { event: "x", data: "one\ntwo" },
    ]);
  });

  it("refuses a multi-line event name", () => {
    expect(() => encodeSSE("a\nb", "x")).toThrow();
    expect(encodeSSEComment("a\nb")).toBe(": a b\n\n");
  });
});
