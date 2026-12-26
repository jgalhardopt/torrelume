// @vitest-environment node
import { z } from "zod";

import { callJsonError, readCallBody } from "@/lib/voice/http";

import { MAX_BODY_BYTES, readAtlasBody } from "./route-guard";

const schema = z.object({ message: z.string() });
const CHUNK = 16 * 1024;

/** A body sent in chunks: no Content-Length, and `sent` says how much of it was asked for. */
function chunked(total: number) {
  const state = { sent: 0 };
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (state.sent >= total) return controller.close();
      state.sent += CHUNK;
      controller.enqueue(new Uint8Array(CHUNK).fill(0x20));
    },
  });
  const request = new Request("http://app.test/api/atlas/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    duplex: "half",
  } as RequestInit);
  return { request, state };
}

describe.each([
  ["readAtlasBody", (request: Request) => readAtlasBody(request, schema)],
  ["readCallBody", (request: Request) => readCallBody(request, schema, MAX_BODY_BYTES)],
])("%s", (_name, read) => {
  it("stops reading a chunked body at the cap", async () => {
    const { request, state } = chunked(32 * 1024 * 1024);
    const result = await read(request);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(callJsonError("payload_too_large").status);
    expect(state.sent).toBeLessThan(MAX_BODY_BYTES + 4 * CHUNK);
  });

  it("reads a body that fits", async () => {
    const request = new Request("http://app.test/api/atlas/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "olá" }),
    });
    expect(await read(request)).toEqual({ ok: true, data: { message: "olá" } });
  });
});
