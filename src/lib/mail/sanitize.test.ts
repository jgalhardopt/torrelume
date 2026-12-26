/**
 * @vitest-environment node
 *
 * ADR-0024 D3 — the sanitiser against hostile mail.
 */
import { describe, expect, it } from "vitest";

import { PNG_1X1_BASE64 } from "./__fixtures__/messages";
import {
  MAX_HTML_DEPTH,
  MAX_INLINED_CHARS,
  revealRemoteImages,
  roughText,
  sanitizeEmailHtml,
  tooHeavyToSanitize,
} from "./sanitize";

const clean = (html: string) => sanitizeEmailHtml(html).html;

// Nothing executable or fetching may survive in any of these.
const DANGER =
  /<script|<style|<iframe|<object|<embed|<form|<meta|<base|<link|<svg|<math|\son\w+=|javascript:|vbscript:|expression\(|url\(/i;

describe("sanitizeEmailHtml — scripts and handlers", () => {
  it.each([
    ["script tag", "<p>a</p><script>alert(1)</script>"],
    ["script with src", '<script src="https://evil.example.test/x.js"></script>'],
    ["uppercase / broken script", "<SCRIPT>alert(1)</SCRIPT><scr<script>ipt>alert(1)</script>"],
    ["onerror", '<img src="x" onerror="alert(1)">'],
    ["onload on body", '<body onload="alert(1)"><p>x</p></body>'],
    ["onmouseover", '<a href="https://ok.example.test" onmouseover="alert(1)">x</a>'],
    ["svg with script", "<svg><script>alert(1)</script><circle onload=alert(1) /></svg>"],
    ["svg onload", '<svg onload="alert(1)"></svg>'],
    ["math", '<math><mi xlink:href="javascript:alert(1)">x</mi></math>'],
  ])("%s is removed", (_name, html) => {
    const out = clean(html);
    expect(out).not.toMatch(DANGER);
    // What is left of a broken tag is escaped text ("ipt&gt;alert(1)"), never markup.
    expect(out).not.toMatch(/<[a-z]+[^>]*alert\(1\)/i);
  });
});

describe("sanitizeEmailHtml — URLs", () => {
  it.each([
    ["javascript:", '<a href="javascript:alert(1)">x</a>'],
    ["JavaScript: mixed case", '<a href="JaVaScRiPt:alert(1)">x</a>'],
    ["entity-encoded", '<a href="&#106;avascript:alert(1)">x</a>'],
    ["hex entity colon", '<a href="javascript&#x3A;alert(1)">x</a>'],
    ["tab inside", '<a href="java\tscript:alert(1)">x</a>'],
    ["encoded tab", '<a href="java&#x09;script:alert(1)">x</a>'],
    ["newline inside", '<a href="java\nscript:alert(1)">x</a>'],
    ["leading spaces and controls", '<a href=" \u0001 javascript:alert(1)">x</a>'],
    ["vbscript:", '<a href="vbscript:msgbox(1)">x</a>'],
    [
      "data: html link",
      '<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>',
    ],
    ["protocol-relative", '<a href="//evil.example.test/x">x</a>'],
    ["relative (same-origin GET)", '<a href="/api/logout">x</a>'],
  ])("%s loses the href", (_name, html) => {
    const out = clean(html);
    expect(out).not.toMatch(/href=/i);
    expect(out).toContain(">x</a>");
  });

  it("keeps http(s) and mailto links, opening in a new tab without opener or referrer", () => {
    const out = clean(
      '<a href="https://example.com/x?a=1&amp;b=2">site</a> <a href="mailto:clara@example.test">mail</a>',
    );
    expect(out).toContain('href="https://example.com/x?a=1&amp;b=2"');
    expect(out).toContain('href="mailto:clara@example.test"');
    expect(out.match(/target="_blank"/g)).toHaveLength(2);
    expect(out.match(/rel="noopener noreferrer"/g)).toHaveLength(2);
  });

  it("does not let the mail choose its own target or rel", () => {
    const out = clean('<a href="https://ok.example.test" target="_top" rel="opener">x</a>');
    expect(out).toContain('target="_blank"');
    expect(out).toContain('rel="noopener noreferrer"');
    expect(out).not.toContain("_top");
  });
});

describe("sanitizeEmailHtml — CSS", () => {
  it.each([
    ["expression()", '<div style="width: expression(alert(1))">x</div>'],
    [
      "url(javascript:)",
      '<div style="background-color: red; background-image: url(javascript:alert(1))">x</div>',
    ],
    ["url() tracker", '<td style="background: url(https://t.example.test/p.gif)">x</td>'],
    ["behavior", '<div style="behavior: url(x.htc)">x</div>'],
    ["-moz-binding", '<div style="-moz-binding: url(x.xml#xss)">x</div>'],
    ["escaped url", '<div style="color: u\\72l(javascript:alert(1))">x</div>'],
  ])("%s is dropped", (_name, html) => {
    const out = clean(html);
    expect(out).not.toMatch(/expression|url\(|behavior|binding|javascript/i);
  });

  it("drops <style> elements with their content", () => {
    const out = clean("<style>body{background:url(https://t.example.test/x)}</style><p>ok</p>");
    expect(out).toBe("<p>ok</p>");
  });

  it("keeps harmless inline styles", () => {
    const out = clean('<p style="color: #07e7cc; font-weight: bold; position: fixed">x</p>');
    expect(out).toContain("color:#07e7cc");
    expect(out).toContain("font-weight:bold");
    expect(out).not.toContain("position");
  });
});

describe("sanitizeEmailHtml — a value cannot end its own declaration", () => {
  it.each([
    ["a line break in a string", `<p style='font-family: "x\n;position:fixed;top:0"'>x</p>`],
    ["a carriage return in a string", `<p style='font-family: "x\r;position:fixed"'>x</p>`],
    ["a semicolon in a string", `<p style='font-family: "x;position:fixed"'>x</p>`],
    ["braces", `<p style='font-family: "x}body{position:fixed"'>x</p>`],
    ["a comment", `<p style='font-family: x/*'>x</p>`],
  ])("%s", (_name, html) => {
    expect(clean(html)).toBe("<p>x</p>");
  });

  it("keeps an ordinary value written over two lines", () => {
    expect(clean('<p style="font-family: Arial,\n  sans-serif; color: red">x</p>')).toBe(
      '<p style="font-family:Arial,   sans-serif;color:red">x</p>',
    );
  });
});

describe("a body that would hold the event loop", () => {
  it("is refused when it nests too deep, before anything else parses it", () => {
    expect(tooHeavyToSanitize("<b></p>".repeat(40_000))).toBe(true);
    expect(tooHeavyToSanitize("<div>".repeat(MAX_HTML_DEPTH + 1))).toBe(true);
    expect(tooHeavyToSanitize("<table><tr><td>".repeat(60) + "ok")).toBe(false);
  });

  it("is refused when the markup is too long; embedded images do not count", () => {
    expect(tooHeavyToSanitize("<p>hello world</p>".repeat(70_000))).toBe(true);
    const image = `<img src="data:image/png;base64,${"A".repeat(3_000_000)}">`;
    expect(tooHeavyToSanitize(`<p>x</p>${image}`)).toBe(false);
    expect(tooHeavyToSanitize(image.repeat(5))).toBe(true);
  });

  it("leaves its words as plain text", () => {
    expect(
      roughText(
        "<html><head><title>T</title></head><style>p{}</style><p>Hello &amp; bye</p><b></p>one<br>two &lt;b&gt;<script>x()</script>",
      ),
    ).toBe("Hello & bye\n\none\ntwo <b>");
    expect(roughText("<".repeat(100_000))).toBe("");
    expect(roughText("a<script>".repeat(50_000))).toBe("a");
  });
});

describe("sanitizeEmailHtml — dangerous elements", () => {
  it.each([
    ["iframe", '<iframe src="https://evil.example.test"></iframe>'],
    ["object", '<object data="x.swf"></object>'],
    ["embed", '<embed src="x.swf">'],
    [
      "form",
      '<form action="https://evil.example.test"><input name="pw"><button>Entrar</button></form>',
    ],
    ["meta refresh", '<meta http-equiv="refresh" content="0;url=https://evil.example.test">'],
    ["base", '<base href="https://evil.example.test/">'],
    ["link stylesheet", '<link rel="stylesheet" href="https://evil.example.test/x.css">'],
    ["frameset", '<frameset><frame src="https://evil.example.test"></frameset>'],
  ])("%s is removed", (_name, html) => {
    const out = clean(html);
    expect(out).not.toMatch(DANGER);
    expect(out).not.toContain("evil.example.test");
    expect(out).not.toMatch(/<input|<button|<frame/i);
  });

  it("drops the head and title text", () => {
    expect(clean("<html><head><title>Segredo</title></head><body><p>ok</p></body></html>")).toBe(
      "<p>ok</p>",
    );
  });

  it.each([
    [
      "an unclosed head",
      "<html><head><title>T</title><p>Corpo sem body</p>",
      "<p>Corpo sem body</p>",
    ],
    ["no body element", "<head><meta charset=utf-8>Texto solto", "Texto solto"],
    [
      "text after head",
      "<html><head><title>T</title></head>Texto e <b>negrito</b>",
      "Texto e <b>negrito</b>",
    ],
  ])("keeps the body text with %s", (_name, html, expected) => {
    expect(clean(html)).toBe(expected);
  });
});

describe("sanitizeEmailHtml — images", () => {
  it("holds remote images back and counts them", () => {
    const r = sanitizeEmailHtml(
      '<img src="https://t.example.test/a.gif" alt="a"><img src="http://t.example.test/b.png"><p>x</p>',
    );
    expect(r.remoteImageCount).toBe(2);
    expect(r.html).not.toMatch(/\ssrc=/);
    expect(r.html).toContain('data-remote-src="https://t.example.test/a.gif"');
    expect(r.html).toContain('data-remote-src="http://t.example.test/b.png"');
  });

  it("never loads srcset or background images", () => {
    const r = sanitizeEmailHtml(
      '<img srcset="https://t.example.test/a.gif 1x"><table background="https://t.example.test/bg.gif"><tr><td background="https://t.example.test/c.gif">x</td></tr></table>',
    );
    expect(r.html).not.toContain("t.example.test");
    expect(r.remoteImageCount).toBe(0);
  });

  it("ignores a data-remote-src the mail sets itself", () => {
    const r = sanitizeEmailHtml('<img data-remote-src="https://t.example.test/a.gif">');
    expect(r.remoteImageCount).toBe(0);
    expect(r.html).not.toContain("t.example.test");
  });

  it("drops relative, protocol-relative and non-image data: sources", () => {
    const out = clean(
      '<img src="/api/logout"><img src="//t.example.test/x"><img src="data:text/html,<script>alert(1)</script>"><img src="data:image/svg+xml;base64,PHN2Zz4=">',
    );
    expect(out).not.toMatch(/src=/);
  });

  it("keeps raster data: images", () => {
    const src = `data:image/png;base64,${PNG_1X1_BASE64}`;
    expect(clean(`<img src="${src}">`)).toContain(`src="${src}"`);
  });

  it("resolves cid: images from the message's inline parts", () => {
    const content = Buffer.from(PNG_1X1_BASE64, "base64");
    const r = sanitizeEmailHtml('<img src="cid:logo@example.test"><img src="cid:missing@x">', {
      inlineImages: [{ contentId: "<logo@example.test>", contentType: "image/png", content }],
    });
    expect(r.html).toContain(`src="data:image/png;base64,${PNG_1X1_BASE64}"`);
    expect(r.html.match(/src=/g)).toHaveLength(1);
    expect(r.remoteImageCount).toBe(0);
  });

  it("stops copying a cid: image once the body holds enough of it", () => {
    const content = new Uint8Array(500 * 1024);
    const r = sanitizeEmailHtml('<img src="cid:big">'.repeat(700), {
      inlineImages: [{ contentId: "big", contentType: "image/png", content }],
    });
    expect(r.html.length).toBeLessThan(MAX_INLINED_CHARS + 100_000);
    expect(r.html.match(/<img src=/g)!.length).toBeGreaterThan(1);
    expect(r.renderedContentIds).toEqual(["big"]);
  });

  it("does not inline an oversized or non-raster cid part", () => {
    const r = sanitizeEmailHtml('<img src="cid:big"><img src="cid:svg">', {
      inlineImages: [
        { contentId: "big", contentType: "image/png", content: new Uint8Array(600 * 1024) },
        { contentId: "svg", contentType: "image/svg+xml", content: new Uint8Array(10) },
      ],
    });
    expect(r.html).not.toMatch(/src=/);
  });
});

describe("revealRemoteImages", () => {
  const held = sanitizeEmailHtml(
    '<p onclick="x()">a</p><img src="https://t.example.test/a.gif?x=1&amp;y=2" alt="a">',
  ).html;

  it("rewrites held images through the builder and still strips handlers", () => {
    const r = revealRemoteImages(held, () => "data:image/png;base64,AAAA");
    expect(r.remoteImageCount).toBe(0);
    expect(r.html).toContain('src="data:image/png;base64,AAAA"');
    expect(r.html).not.toContain("onclick");
  });

  it("passes the builder the decoded URL", () => {
    const seen: string[] = [];
    revealRemoteImages(held, (u) => (seen.push(u), null));
    expect(seen).toEqual(["https://t.example.test/a.gif?x=1&y=2"]);
  });

  it("uses the caller's builder (a signed URL or a data: URL) and keeps images it refuses", () => {
    const signed = revealRemoteImages(
      held,
      (u) => `/api/mail/image?url=${encodeURIComponent(u)}&sig=abc`,
    );
    expect(signed.html).toContain("sig=abc");
    const refused = revealRemoteImages(held, () => null);
    expect(refused.remoteImageCount).toBe(1);
    expect(refused.html).not.toMatch(/\ssrc=/);
  });
});
