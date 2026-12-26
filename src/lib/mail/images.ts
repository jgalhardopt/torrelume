import "server-only";

/**
 * Correio (ADR-0024 D3.5) — "Mostrar imagens": the server fetches a message's remote
 * images itself and hands them back **inlined as `data:` URLs**, so the sandboxed `srcdoc` frame
 * loads nothing from the network and the app's `img-src 'self' data: …` stays as it is.
 *
 * Why not a proxy route: the frame has an opaque origin (no `allow-same-origin`), so its image
 * requests are cross-site and carry no SameSite=Lax session cookie — an admin-gated
 * `/api/mail/image` would answer 401, and an unauthenticated one would be an open proxy. Inlining
 * needs no cookie, no signing key and no new route.
 *
 * Every fetch:
 *   - goes through `checkRemoteImageUrl` (https on 443 only, no userinfo, no internal names, every
 *     resolved address public) and connects to the **vetted address** with the hostname as TLS
 *     servername (no second DNS answer between check and connect);
 *   - follows at most `MAX_REDIRECTS` redirects by hand, each target checked again;
 *   - sends no cookie and no referrer, accepts raster images only, and keeps the body only if its
 *     first bytes are PNG, JPEG, GIF, WebP or BMP (the type comes from the bytes, not the header —
 *     so an SVG or an HTML page never becomes an image);
 *   - stops at `MAX_IMAGE_BYTES`, `IMAGE_TIMEOUT_MS`; the whole batch at `MAX_IMAGES`,
 *     `MAX_TOTAL_BYTES` and `BATCH_TIMEOUT_MS`; the body it writes at `MAX_INLINED_CHARS`.
 * An image that fails any of this stays held (`data-remote-src`) and counts in `remoteImageCount`.
 */
import { request as httpsRequest } from "node:https";
import type { IncomingHttpHeaders } from "node:http";
import type { LookupFunction } from "node:net";

import { MAX_INLINED_CHARS, revealRemoteImages, type SanitizedHtml } from "./sanitize";
import { checkRemoteImageUrl, defaultResolver, type Resolver } from "./ssrf";

export const MAX_IMAGES = 40;
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 8 * 1024 * 1024;
export const IMAGE_TIMEOUT_MS = 8_000;
export const BATCH_TIMEOUT_MS = 20_000;
export const MAX_REDIRECTS = 3;
const CONCURRENCY = 6;

export type TransportResponse = {
  status: number;
  headers: IncomingHttpHeaders;
  body: AsyncIterable<Uint8Array>;
  /** Stops reading (the caller hit a limit). */
  abort: () => void;
};

/** One GET to `url`, connected to `address` (already vetted). Injected in tests. */
export type Transport = (
  url: URL,
  target: { address: string; family: 4 | 6 },
  signal: AbortSignal,
) => Promise<TransportResponse>;

// Generic on purpose: the sender's server learns the mail was opened, not which product opened it.
const UA = "Mozilla/5.0 (compatible; image-fetch)";

export const httpsTransport: Transport = (url, target, signal) =>
  new Promise((resolve, reject) => {
    // Pin the connection to the vetted address; the hostname stays for SNI and the certificate.
    const lookup: LookupFunction = (_hostname, options, callback) => {
      if (typeof options === "object" && options !== null && options.all) {
        (callback as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [
          { address: target.address, family: target.family },
        ]);
      } else {
        callback(null, target.address, target.family);
      }
    };
    const req = httpsRequest(
      url,
      {
        method: "GET",
        lookup,
        servername: url.hostname,
        signal,
        headers: { "user-agent": UA, accept: "image/*", "accept-encoding": "identity" },
        timeout: IMAGE_TIMEOUT_MS,
      },
      (res) => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: res,
          abort: () => res.destroy(),
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });

const SIGNATURES: { type: string; test: (b: Uint8Array) => boolean }[] = [
  {
    type: "image/png",
    test: (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  },
  { type: "image/jpeg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  {
    type: "image/gif",
    test: (b) => b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38,
  },
  {
    type: "image/webp",
    test: (b) =>
      b[0] === 0x52 &&
      b[1] === 0x49 &&
      b[2] === 0x46 &&
      b[3] === 0x46 &&
      b[8] === 0x57 &&
      b[9] === 0x45 &&
      b[10] === 0x42 &&
      b[11] === 0x50,
  },
  { type: "image/bmp", test: (b) => b[0] === 0x42 && b[1] === 0x4d },
];

/** The raster type the bytes say they are, or null. */
export function sniffImageType(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  return SIGNATURES.find((s) => s.test(bytes))?.type ?? null;
}

export type FetchImageOptions = {
  resolve?: Resolver;
  transport?: Transport;
  signal?: AbortSignal;
  /** Bytes still allowed in this batch. */
  budget?: number;
};

export type FetchedImage = { contentType: string; bytes: Uint8Array };

/** Fetches one remote image under every rule above. Null when it is refused or fails. */
export async function fetchRemoteImage(
  raw: string,
  opts: FetchImageOptions = {},
): Promise<FetchedImage | null> {
  const resolve = opts.resolve ?? defaultResolver;
  const transport = opts.transport ?? httpsTransport;
  const limit = Math.min(MAX_IMAGE_BYTES, opts.budget ?? MAX_IMAGE_BYTES);
  const timeout = AbortSignal.timeout(IMAGE_TIMEOUT_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;

  let current = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const check = await checkRemoteImageUrl(current, resolve);
    if (!check.ok) return null;

    let res: TransportResponse;
    try {
      res = await transport(check.url, { address: check.address, family: check.family }, signal);
    } catch {
      return null;
    }

    if (res.status >= 300 && res.status < 400) {
      res.abort();
      const location = res.headers.location;
      if (typeof location !== "string" || location === "") return null;
      try {
        current = new URL(location, check.url).href;
      } catch {
        return null;
      }
      continue;
    }
    if (res.status !== 200) {
      res.abort();
      return null;
    }
    const declared = Number(res.headers["content-length"] ?? "0");
    if (Number.isFinite(declared) && declared > limit) {
      res.abort();
      return null;
    }

    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for await (const chunk of res.body) {
        size += chunk.byteLength;
        if (size > limit || signal.aborted) {
          res.abort();
          return null;
        }
        chunks.push(chunk);
      }
    } catch {
      return null;
    }
    const bytes = Buffer.concat(chunks);
    const contentType = sniffImageType(bytes);
    return contentType ? { contentType, bytes } : null;
  }
  return null;
}

/** The distinct held image URLs of a sanitised body, in document order. */
export function heldImageUrls(sanitizedHtml: string): string[] {
  const urls = new Set<string>();
  revealRemoteImages(sanitizedHtml, (url) => {
    urls.add(url);
    return null;
  });
  return [...urls];
}

export type InlineResult = SanitizedHtml & { loaded: number; failed: number };

/**
 * "Mostrar imagens": fetch every held https image (up to the caps) and return the body with them
 * inlined as `data:` URLs. Images over a cap, over http, or that fail stay held.
 */
export async function inlineRemoteImages(
  sanitizedHtml: string,
  opts: { resolve?: Resolver; transport?: Transport } = {},
): Promise<InlineResult> {
  const urls = heldImageUrls(sanitizedHtml).slice(0, MAX_IMAGES);
  const batch = AbortSignal.timeout(BATCH_TIMEOUT_MS);
  const found = new Map<string, string>();
  let used = 0;
  let failed = 0;
  let next = 0;

  const worker = async () => {
    while (next < urls.length && !batch.aborted) {
      const url = urls[next++]!;
      const budget = MAX_TOTAL_BYTES - used;
      if (budget <= 0) {
        failed += 1;
        continue;
      }
      const image = await fetchRemoteImage(url, { ...opts, signal: batch, budget });
      if (!image || used + image.bytes.byteLength > MAX_TOTAL_BYTES) {
        failed += 1;
        continue;
      }
      used += image.bytes.byteLength;
      found.set(
        url,
        `data:${image.contentType};base64,${Buffer.from(image.bytes).toString("base64")}`,
      );
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, urls.length) }, worker));

  // The download cap counts each image once; a body may show one image thousands of times, so what
  // is written out has its own budget. Uses past it stay held.
  let written = 0;
  const out = revealRemoteImages(sanitizedHtml, (url) => {
    const data = found.get(url);
    if (data === undefined || written + data.length > MAX_INLINED_CHARS) return null;
    written += data.length;
    return data;
  });
  return { ...out, loaded: found.size, failed };
}
