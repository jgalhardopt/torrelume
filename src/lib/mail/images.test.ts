import { describe, expect, it, vi } from "vitest";

import {
  MAX_IMAGE_BYTES,
  fetchRemoteImage,
  heldImageUrls,
  inlineRemoteImages,
  sniffImageType,
  type Transport,
  type TransportResponse,
} from "./images";
import { MAX_INLINED_CHARS, sanitizeEmailHtml } from "./sanitize";
import type { Resolver } from "./ssrf";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0, 0, 0]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');

const publicResolver: Resolver = async () => [{ address: "93.184.216.34", family: 4 }];

function respond(
  status: number,
  body: Uint8Array = new Uint8Array(),
  headers: Record<string, string> = {},
): TransportResponse {
  return {
    status,
    headers,
    body: (async function* () {
      yield body;
    })(),
    abort: vi.fn(),
  };
}

function transportFrom(map: Record<string, () => TransportResponse>): Transport & {
  calls: { url: string; address: string }[];
} {
  const calls: { url: string; address: string }[] = [];
  const t = (async (url: URL, target: { address: string }) => {
    calls.push({ url: url.href, address: target.address });
    const make = map[url.href];
    if (!make) throw new Error(`unexpected ${url.href}`);
    return make();
  }) as unknown as Transport & { calls: typeof calls };
  t.calls = calls;
  return t;
}

describe("sniffImageType", () => {
  it("reads the type from the bytes, never from a header", () => {
    expect(sniffImageType(PNG)).toBe("image/png");
    expect(sniffImageType(GIF)).toBe("image/gif");
    expect(sniffImageType(SVG)).toBeNull();
    expect(sniffImageType(new Uint8Array([0xff, 0xd8]))).toBeNull();
  });
});

describe("fetchRemoteImage", () => {
  it("fetches an https image, connecting to the vetted address", async () => {
    const t = transportFrom({ "https://img.example.com/a.png": () => respond(200, PNG) });
    const r = await fetchRemoteImage("https://img.example.com/a.png", {
      resolve: publicResolver,
      transport: t,
    });
    expect(r?.contentType).toBe("image/png");
    expect(t.calls).toEqual([{ url: "https://img.example.com/a.png", address: "93.184.216.34" }]);
  });

  it("refuses http, private addresses and internal names without connecting", async () => {
    const t = transportFrom({});
    const priv: Resolver = async () => [{ address: "10.0.0.5", family: 4 }];
    expect(await fetchRemoteImage("http://img.example.com/a.png", { transport: t })).toBeNull();
    expect(
      await fetchRemoteImage("https://img.example.com/a.png", { resolve: priv, transport: t }),
    ).toBeNull();
    expect(await fetchRemoteImage("https://127.0.0.1/a.png", { transport: t })).toBeNull();
    expect(await fetchRemoteImage("https://box.ts.net/a.png", { transport: t })).toBeNull();
    expect(t.calls).toEqual([]);
  });

  it("checks every redirect target again", async () => {
    const resolve: Resolver = async (host) =>
      host === "evil.example.com"
        ? [{ address: "169.254.169.254", family: 4 }]
        : [{ address: "93.184.216.34", family: 4 }];
    const t = transportFrom({
      "https://img.example.com/a.png": () =>
        respond(302, undefined, { location: "https://evil.example.com/meta" }),
    });
    expect(
      await fetchRemoteImage("https://img.example.com/a.png", { resolve, transport: t }),
    ).toBeNull();
    expect(t.calls).toHaveLength(1);
  });

  it("follows a safe redirect, at most three hops", async () => {
    const t = transportFrom({
      "https://img.example.com/a": () => respond(301, undefined, { location: "/b" }),
      "https://img.example.com/b": () => respond(200, GIF),
    });
    const r = await fetchRemoteImage("https://img.example.com/a", {
      resolve: publicResolver,
      transport: t,
    });
    expect(r?.contentType).toBe("image/gif");

    const loop = transportFrom({
      "https://img.example.com/x": () => respond(302, undefined, { location: "/x" }),
    });
    expect(
      await fetchRemoteImage("https://img.example.com/x", {
        resolve: publicResolver,
        transport: loop,
      }),
    ).toBeNull();
    expect(loop.calls).toHaveLength(4);
  });

  it("refuses SVG or HTML whatever the content-type says, and anything too large", async () => {
    const t = transportFrom({
      "https://img.example.com/s.png": () => respond(200, SVG, { "content-type": "image/png" }),
      "https://img.example.com/big.png": () =>
        respond(200, PNG, { "content-length": String(MAX_IMAGE_BYTES + 1) }),
      "https://img.example.com/404.png": () => respond(404),
    });
    for (const u of ["s.png", "big.png", "404.png"]) {
      expect(
        await fetchRemoteImage(`https://img.example.com/${u}`, {
          resolve: publicResolver,
          transport: t,
        }),
      ).toBeNull();
    }
  });

  it("stops reading a body that grows past the limit", async () => {
    const big = new Uint8Array(MAX_IMAGE_BYTES + 10);
    big.set(PNG);
    const t = transportFrom({ "https://img.example.com/a.png": () => respond(200, big) });
    expect(
      await fetchRemoteImage("https://img.example.com/a.png", {
        resolve: publicResolver,
        transport: t,
      }),
    ).toBeNull();
  });
});

describe("inlineRemoteImages — one image used many times", () => {
  it("writes it until the body's budget is spent; the other uses stay held", async () => {
    const big = new Uint8Array(1024 * 1024);
    big.set(PNG);
    const url = "https://img.example.test/a.png";
    const body = sanitizeEmailHtml(`<img src="${url}">`.repeat(500)).html;
    const out = await inlineRemoteImages(body, {
      resolve: publicResolver,
      transport: transportFrom({ [url]: () => respond(200, big) }),
    });
    expect(out.html.length).toBeLessThan(MAX_INLINED_CHARS + 100_000);
    expect(out.html.match(/src="data:/g)!.length).toBeGreaterThan(1);
    expect(out.remoteImageCount).toBeGreaterThan(400);
  });
});

describe("inlineRemoteImages", () => {
  const held = sanitizeEmailHtml(
    '<p>Olá</p><img src="https://img.example.com/a.png" alt="a">' +
      '<img src="https://img.example.com/a.png" alt="again">' +
      '<img src="https://img.example.com/s.png" alt="svg">' +
      '<img src="http://img.example.com/plain.png" alt="http">',
  ).html;

  it("lists each held URL once", () => {
    expect(heldImageUrls(held)).toEqual([
      "https://img.example.com/a.png",
      "https://img.example.com/s.png",
      "http://img.example.com/plain.png",
    ]);
  });

  it("inlines what it could fetch as data: URLs and keeps the rest held", async () => {
    const t = transportFrom({
      "https://img.example.com/a.png": () => respond(200, PNG),
      "https://img.example.com/s.png": () => respond(200, SVG),
    });
    const r = await inlineRemoteImages(held, { resolve: publicResolver, transport: t });
    expect(r.loaded).toBe(1);
    expect(r.failed).toBe(2);
    expect(r.html.match(/src="data:image\/png;base64,/g)).toHaveLength(2);
    expect(r.remoteImageCount).toBe(2);
    expect(r.html).not.toMatch(/\ssrc="https?:/);
    // The same URL was fetched once.
    expect(t.calls.filter((c) => c.url.endsWith("/a.png"))).toHaveLength(1);
  });
});
