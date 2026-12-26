import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COVER_FULL,
  MediaError,
  fitContain,
  fitWithin,
  makeVariants,
  optimizeImage,
} from "./optimize";

/** jsdom has neither `createImageBitmap` nor a real canvas encoder, so both are stubbed. */
function stubPipeline(options: {
  readonly encodesWebp: boolean;
  readonly bitmap?: { width: number; height: number };
}) {
  const size = options.bitmap ?? { width: 4000, height: 2000 };
  const close = vi.fn();
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ ...size, close })),
  );

  const drawn: Array<{ x: number; y: number; width: number; height: number }> = [];
  const fills: Array<{ color: string; width: number; height: number }> = [];
  class FakeOffscreenCanvas {
    constructor(
      readonly width: number,
      readonly height: number,
    ) {}
    getContext() {
      return {
        fillStyle: "",
        fillRect(
          this: { fillStyle: string },
          _x: number,
          _y: number,
          width: number,
          height: number,
        ) {
          fills.push({ color: this.fillStyle, width, height });
        },
        drawImage: (_source: unknown, x: number, y: number, width: number, height: number) => {
          drawn.push({ x, y, width, height });
        },
      };
    }
    async convertToBlob({ type }: { type: string }) {
      // A browser without a WebP encoder silently hands back a PNG instead.
      const produced = options.encodesWebp ? type : "image/png";
      return new Blob(["x"], { type: produced });
    }
  }
  vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);

  return { drawn, fills, close };
}

const image = (bytes: number, type = "image/jpeg"): Blob =>
  new Blob([new Uint8Array(bytes)], { type });

beforeEach(() => {
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fitWithin", () => {
  it("contain-fits without ever upscaling", () => {
    expect(fitWithin(4000, 2000, 1600)).toEqual({ width: 1600, height: 800 });
    expect(fitWithin(300, 900, 320)).toEqual({ width: 107, height: 320 });
    expect(fitWithin(120, 80, 1600)).toEqual({ width: 120, height: 80 });
  });
});

describe("fitContain", () => {
  it("centres a landscape source inside a square box", () => {
    expect(fitContain(400, 200, 100, 100)).toEqual({ width: 100, height: 50, x: 0, y: 25 });
  });

  it("centres a portrait source inside a square box", () => {
    expect(fitContain(200, 400, 100, 100)).toEqual({ width: 50, height: 100, x: 25, y: 0 });
  });

  it("fills a square source edge to edge", () => {
    expect(fitContain(300, 300, 100, 100)).toEqual({ width: 100, height: 100, x: 0, y: 0 });
  });

  it("never upscales a source smaller than the box — it centres it at its own size", () => {
    expect(fitContain(50, 50, 100, 100)).toEqual({ width: 50, height: 50, x: 25, y: 25 });
  });
});

describe("optimizeImage", () => {
  it("rejects a non-image and an oversized file before decoding anything", async () => {
    const decode = vi.fn();
    vi.stubGlobal("createImageBitmap", decode);

    await expect(optimizeImage(image(10, "application/pdf"), COVER_FULL)).rejects.toMatchObject({
      code: "not_an_image",
    });
    await expect(optimizeImage(image(11 * 1024 * 1024), COVER_FULL)).rejects.toBeInstanceOf(
      MediaError,
    );
    expect(decode).not.toHaveBeenCalled();
  });

  it("resizes to the long edge and re-encodes as webp", async () => {
    const { drawn, close } = stubPipeline({ encodesWebp: true });

    const result = await optimizeImage(image(1000), COVER_FULL);

    expect(drawn).toEqual([{ x: 0, y: 0, width: 1600, height: 800 }]);
    expect(result).toMatchObject({ width: 1600, height: 800, mime: "image/webp", optimized: true });
    expect(result.blob.type).toBe("image/webp");
    expect(close).toHaveBeenCalled();
  });

  it("falls back to the original bytes when the browser cannot encode webp", async () => {
    stubPipeline({ encodesWebp: false });
    const original = image(1000);

    const result = await optimizeImage(original, COVER_FULL);

    expect(result.blob).toBe(original);
    expect(result).toMatchObject({
      width: 4000,
      height: 2000,
      mime: "image/jpeg",
      optimized: false,
    });
  });

  it("reports a decode failure instead of uploading unknown bytes", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn(async () => {
        throw new Error("corrupt");
      }),
    );
    await expect(optimizeImage(image(10), COVER_FULL)).rejects.toMatchObject({
      code: "decode_failed",
    });
  });
});

describe("makeVariants", () => {
  it("produces a 1600 px full and a 320×320 square thumb from one file", async () => {
    const { drawn } = stubPipeline({ encodesWebp: true });

    const { full, thumb } = await makeVariants(image(1000));

    expect(full).toMatchObject({ width: 1600, height: 800, mime: "image/webp", optimized: true });
    // Always the square canvas, regardless of the 4000×2000 source's own aspect ratio:
    // project thumbnails always render square.
    expect(thumb).toMatchObject({ width: 320, height: 320, mime: "image/webp", optimized: true });

    // The full variant draws edge-to-edge; the thumb contain-fits and letterboxes vertically
    // (a 2:1 source in a 1:1 box) instead of being cropped to fill the square.
    expect(drawn).toEqual([
      { x: 0, y: 0, width: 1600, height: 800 },
      { x: 0, y: 80, width: 320, height: 160 },
    ]);
  });

  it("redraws the thumb over a black backdrop when the browser cannot encode webp", async () => {
    const { fills } = stubPipeline({ encodesWebp: false });

    const { thumb } = await makeVariants(image(1000));

    // The full variant gives up on a fallback (returns the original bytes unmodified), but the
    // thumb keeps the square canvas and simply loses the "optimized" flag — the letterbox around
    // a 2:1 source in a 1:1 box must never render as whatever colour the browser left behind.
    expect(thumb).toMatchObject({ width: 320, height: 320, mime: "image/png", optimized: false });
    expect(fills).toEqual([{ color: "#000000", width: 320, height: 320 }]);
  });
});
