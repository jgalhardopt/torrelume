/** @vitest-environment node */
import { describe, expect, it, vi } from "vitest";

import { readCappedBody } from "./read-body";

function chunked(chunks: readonly string[], onCancel = vi.fn()): Request {
  const encoder = new TextEncoder();
  const queue = [...chunks];
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        const next = queue.shift();
        if (next === undefined) controller.close();
        else controller.enqueue(encoder.encode(next));
      },
      cancel: onCancel,
    },
    { highWaterMark: 0 },
  );
  return new Request("http://app.test", { method: "POST", body, duplex: "half" } as RequestInit);
}

describe("readCappedBody", () => {
  it("returns the text of a body within the cap", async () => {
    expect(await readCappedBody(chunked(["ab", "ç"]), 4)).toBe("abç");
    expect(await readCappedBody(new Request("http://app.test"), 4)).toBe("");
  });

  it("stops reading a chunked body at the cap", async () => {
    const cancelled = vi.fn();
    const request = chunked(["aaaa", "bbbb", "cccc", "dddd"], cancelled);
    expect(await readCappedBody(request, 6)).toBe("too_large");
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("refuses on the declared length without reading", async () => {
    const cancelled = vi.fn();
    const request = chunked(["a"], cancelled);
    request.headers.set("content-length", "7");
    expect(await readCappedBody(request, 6)).toBe("too_large");
    expect(request.bodyUsed).toBe(false);
  });

  it("reports invalid UTF-8 as unreadable", async () => {
    const request = new Request("http://app.test", {
      method: "POST",
      body: new Uint8Array([0xff, 0xfe]),
    });
    expect(await readCappedBody(request, 6)).toBe("unreadable");
  });
});
