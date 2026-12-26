/**
 * "ultra optimized image upload" (ADR-0008), client side, with no dependencies.
 *
 * The browser already ships an image pipeline: `createImageBitmap` decodes (and, with
 * `imageOrientation: 'from-image'`, applies the EXIF rotation a phone photo carries), a canvas
 * resamples, and `convertToBlob`/`toBlob` encodes WebP. A 4 MB phone JPEG leaves here as a
 * ~150 KB WebP and a ~10 KB thumb, so the bytes that cross the wire — and the bytes Supabase
 * bills for — are the resized ones.
 *
 * Everything degrades rather than throws:
 * - no `OffscreenCanvas` → a detached `<canvas>`;
 * - no WebP encoder (old Safari) → the original bytes, at the original size;
 * - a 2D context that will not initialise → the original bytes.
 *
 * The two hard rejections are the ones the bucket also enforces (`image/*`, 10 MB in
 * `20260916000017_storage_buckets.sql`): failing here costs a user zero round trips.
 *
 * Browser-only by construction — it is called from `CoverUpload`, never from a Server Action.
 */
import { tr } from "@/i18n/canvas";
import { COLOR } from "@/lib/theme/tokens";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export type MediaErrorCode = "not_an_image" | "too_large" | "decode_failed";

/** Carries a code so the UI can pick its own wording instead of parsing a message. */
export class MediaError extends Error {
  readonly code: MediaErrorCode;

  constructor(code: MediaErrorCode, message: string) {
    super(message);
    this.name = "MediaError";
    this.code = code;
  }
}

export type OptimizeOptions = {
  /** Longest edge of the result, in px. Images smaller than this are never upscaled. */
  readonly maxEdge: number;
  /** 0…1, passed straight to the encoder. */
  readonly quality: number;
  readonly type: string;
};

export type OptimizedImage = {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  /** The MIME type actually produced — `type` on success, the original's on a fallback. */
  readonly mime: string;
  /** `false` when the browser could not encode `options.type` and the original came back. */
  readonly optimized: boolean;
};

/** docs/03 §3: the slide-over shows the full variant, the canvas node the thumb. */
export const COVER_FULL: OptimizeOptions = { maxEdge: 1600, quality: 0.82, type: "image/webp" };
/** `maxEdge` is the side of the square canvas `optimizeSquareThumb` renders onto. */
export const COVER_THUMB: OptimizeOptions = { maxEdge: 320, quality: 0.75, type: "image/webp" };

export type CoverVariants = {
  readonly full: OptimizedImage;
  readonly thumb: OptimizedImage;
};

/**
 * Contain-fit a `srcWidth`×`srcHeight` source inside a `boxWidth`×`boxHeight` box, centred, never
 * upscaled — a horizontal image shows in full, with empty space above
 * and below. The `1` cap on `scale` is what makes a source smaller than
 * the box come back at its own size, centred, rather than stretched up to fill it.
 *
 * Pure, so the square-thumb sizing rule (`makeVariants`) is testable without a canvas.
 */
export function fitContain(
  srcWidth: number,
  srcHeight: number,
  boxWidth: number,
  boxHeight: number,
): {
  readonly width: number;
  readonly height: number;
  readonly x: number;
  readonly y: number;
} {
  const sw = Math.max(1, Math.round(srcWidth));
  const sh = Math.max(1, Math.round(srcHeight));
  const bw = Math.max(1, Math.round(boxWidth));
  const bh = Math.max(1, Math.round(boxHeight));

  const scale = Math.min(bw / sw, bh / sh, 1);
  const width = Math.max(1, Math.round(sw * scale));
  const height = Math.max(1, Math.round(sh * scale));

  return {
    width,
    height,
    x: Math.round((bw - width) / 2),
    y: Math.round((bh - height) / 2),
  };
}

/** Contain-fit, never upscale. Pure, so the sizing rule is testable on its own. */
export function fitWithin(
  width: number,
  height: number,
  maxEdge: number,
): { readonly width: number; readonly height: number } {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const longest = Math.max(w, h);
  if (!Number.isFinite(maxEdge) || maxEdge <= 0 || longest <= maxEdge)
    return { width: w, height: h };

  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

type Surface = {
  /** Mirrors `CanvasRenderingContext2D.drawImage(image, dx, dy, dWidth, dHeight)` exactly. */
  readonly draw: (
    bitmap: CanvasImageSource,
    x: number,
    y: number,
    width: number,
    height: number,
  ) => void;
  /** Paints a solid backdrop before `draw` — the black letterbox a non-alpha fallback needs. */
  readonly fillRect: (color: string, width: number, height: number) => void;
  readonly encode: (type: string, quality: number) => Promise<Blob | null>;
};

function makeSurface(width: number, height: number): Surface | null {
  if (typeof OffscreenCanvas === "function") {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (context !== null) {
      return {
        draw: (bitmap, x, y, w, h) => context.drawImage(bitmap, x, y, w, h),
        fillRect: (color, w, h) => {
          context.fillStyle = color;
          context.fillRect(0, 0, w, h);
        },
        encode: (type, quality) => canvas.convertToBlob({ type, quality }).catch(() => null),
      };
    }
  }

  if (typeof document === "undefined") return null;

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (context === null) return null;

  return {
    draw: (bitmap, x, y, w, h) => context.drawImage(bitmap, x, y, w, h),
    fillRect: (color, w, h) => {
      context.fillStyle = color;
      context.fillRect(0, 0, w, h);
    },
    encode: (type, quality) =>
      new Promise((resolve) => {
        canvas.toBlob((blob) => resolve(blob), type, quality);
      }),
  };
}

const assertUsable = (file: Blob): void => {
  if (!file.type.startsWith("image/")) {
    throw new MediaError("not_an_image", tr("Only images are accepted."));
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new MediaError("too_large", tr("The image is over 10 MB."));
  }
};

async function decode(file: Blob): Promise<ImageBitmap> {
  if (typeof createImageBitmap !== "function") {
    throw new MediaError("decode_failed", tr("This browser cannot read the image."));
  }
  try {
    // `from-image` is the whole reason a portrait phone photo does not arrive sideways.
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new MediaError("decode_failed", tr("Could not read the image."));
  }
}

/**
 * Decode → contain-fit → re-encode. Returns the original bytes unchanged (with the decoded
 * dimensions, so EXIF rotation is still reflected) when the browser cannot produce
 * `options.type` — `toBlob` silently substitutes PNG in that case, which would be *larger*
 * than the JPEG we started with, so the substitution is detected and rejected.
 */
export async function optimizeImage(file: Blob, options: OptimizeOptions): Promise<OptimizedImage> {
  assertUsable(file);

  const bitmap = await decode(file);
  try {
    const { width, height } = fitWithin(bitmap.width, bitmap.height, options.maxEdge);
    const surface = makeSurface(width, height);

    if (surface !== null) {
      surface.draw(bitmap, 0, 0, width, height);
      const blob = await surface.encode(options.type, options.quality);
      if (blob !== null && blob.size > 0 && blob.type === options.type) {
        return { blob, width, height, mime: options.type, optimized: true };
      }
    }

    return {
      blob: file,
      width: bitmap.width,
      height: bitmap.height,
      mime: file.type,
      optimized: false,
    };
  } finally {
    bitmap.close?.();
  }
}

/**
 * The thumb: a `edge`×`edge` **square** canvas in which the whole image stays visible. The source
 * is contain-fit and centred (`fitContain`) rather than cropped, so a landscape or portrait photo
 * always shows in full, letterboxed by transparency.
 *
 * A browser without a WebP encoder substitutes a format the canvas *can* produce (`makeSurface`'s
 * caller, `optimizeImage`, documents the same substitution). Unlike the full variant, the thumb
 * does not discard that work: the substitute usually still carries alpha (historically PNG), but
 * on the rare engine where it does not, the canvas is redrawn once more over a solid `#000000`
 * so the letterbox never renders as whatever colour the browser happened to leave behind.
 */
async function optimizeSquareThumb(file: Blob, options: OptimizeOptions): Promise<OptimizedImage> {
  assertUsable(file);

  const bitmap = await decode(file);
  try {
    const edge = options.maxEdge;
    const fit = fitContain(bitmap.width, bitmap.height, edge, edge);
    const surface = makeSurface(edge, edge);

    if (surface !== null) {
      surface.draw(bitmap, fit.x, fit.y, fit.width, fit.height);
      const first = await surface.encode(options.type, options.quality);

      if (first !== null && first.size > 0) {
        if (first.type === options.type) {
          return { blob: first, width: edge, height: edge, mime: first.type, optimized: true };
        }

        const backdrop = makeSurface(edge, edge);
        if (backdrop !== null) {
          backdrop.fillRect(COLOR.bg, edge, edge);
          backdrop.draw(bitmap, fit.x, fit.y, fit.width, fit.height);
          const second = await backdrop.encode(options.type, options.quality);
          if (second !== null && second.size > 0) {
            return { blob: second, width: edge, height: edge, mime: second.type, optimized: false };
          }
        }

        return { blob: first, width: edge, height: edge, mime: first.type, optimized: false };
      }
    }

    return {
      blob: file,
      width: bitmap.width,
      height: bitmap.height,
      mime: file.type,
      optimized: false,
    };
  } finally {
    bitmap.close?.();
  }
}

/**
 * The two variants one cover needs. Sequential on purpose: two simultaneous decodes of a 12 MP
 * photo is the one thing that makes this pipeline expensive on a phone.
 */
export async function makeVariants(file: Blob): Promise<CoverVariants> {
  const full = await optimizeImage(file, COVER_FULL);
  const thumb = await optimizeSquareThumb(file, COVER_THUMB);
  return { full, thumb };
}
