import { afterEach, describe, expect, it, vi } from "vitest";

import { byteLength, httpCallApi } from "./api";
import { AudioStartError, base64FromBuffer, bufferFromBase64, createAudioEngine } from "./audio";
import { BEACON_BYTES_MAX } from "./contract";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("PCM ↔ base64", () => {
  it("round-trips s16le", () => {
    const pcm = new Int16Array([0, 1, -1, 32767, -32768]).buffer;
    expect(new Int16Array(bufferFromBase64(base64FromBuffer(pcm)))).toEqual(new Int16Array(pcm));
  });
});

describe("createAudioEngine", () => {
  it("without Web Audio (jsdom, an old browser) refuses with 'unsupported'", async () => {
    const engine = createAudioEngine();
    await expect(
      engine.start({
        onChunk: () => undefined,
        onPlayback: () => undefined,
        onMicLost: () => undefined,
      }),
    ).rejects.toEqual(new AudioStartError("unsupported"));
  });
});

describe("httpCallApi", () => {
  it("token: POSTs { call_id } for a re-mint and reads the §11.5 error with its details", async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              code: "call_active",
              message: "Já há uma chamada aberta.",
              details: { call_id: "x" },
            },
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const result = await httpCallApi.token("abc");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/atlas/call/token",
      expect.objectContaining({ method: "POST", body: JSON.stringify({ call_id: "abc" }) }),
    );
    expect(result).toEqual({
      ok: false,
      status: 409,
      code: "call_active",
      message: "Já há uma chamada aberta.",
      details: { call_id: "x" },
    });
  });

  it("a proxy page instead of JSON still gives a pt-PT sentence", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>", { status: 503 })),
    );
    const result = await httpCallApi.token();
    expect(result).toMatchObject({
      ok: false,
      code: "voice_offline",
      message: "Voz indisponível. Tenta mais tarde.",
    });
  });

  it("beacon: a JSON Blob under 60 KB; a bigger body is refused, not truncated", () => {
    const sendBeacon = vi.fn(() => true);
    vi.stubGlobal("navigator", { ...navigator, sendBeacon });
    expect(httpCallApi.beacon("/api/atlas/call/end", { call_id: "x" })).toBe(true);
    const blob = (sendBeacon.mock.calls[0] as unknown as [string, Blob])[1];
    expect(blob.type).toBe("application/json");

    const big = { turns: ["x".repeat(BEACON_BYTES_MAX)] };
    expect(byteLength(big)).toBeGreaterThan(BEACON_BYTES_MAX);
    expect(httpCallApi.beacon("/api/atlas/call/end", big)).toBe(false);
    expect(sendBeacon).toHaveBeenCalledTimes(1);
  });
});
