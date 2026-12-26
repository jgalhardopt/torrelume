import { describe, expect, it } from "vitest";

import {
  assembleMessage,
  htmlToText,
  isBlankHtml,
  MAIL_FONTS,
  sanitizeOutgoingHtml,
  textToHtml,
} from "./compose-html";

describe("sanitizeOutgoingHtml (ADR-0028 D1)", () => {
  it("keeps the editor's formatting", () => {
    const html =
      "<p>Olá <strong>Tomas</strong>, <em>obrigado</em> <u>pela</u> <s>visita</s>.</p><ul><li><p>um</p></li></ul><blockquote><p>citação</p></blockquote>";
    expect(sanitizeOutgoingHtml(html)).toBe(html);
  });

  it("keeps the allowed fonts and sizes, drops any other style", () => {
    const georgia = MAIL_FONTS[1].value;
    expect(sanitizeOutgoingHtml(`<p><span style="font-family: ${georgia}">x</span></p>`)).toBe(
      `<p><span style="font-family:${georgia}">x</span></p>`,
    );
    expect(sanitizeOutgoingHtml('<p><span style="font-size: 18px">x</span></p>')).toBe(
      '<p><span style="font-size:18px">x</span></p>',
    );
    expect(
      sanitizeOutgoingHtml(
        '<p><span style="font-family: Comic Sans MS; color: red; font-size: 40px">x</span></p>',
      ),
    ).toBe("<p><span>x</span></p>");
    expect(sanitizeOutgoingHtml('<p><span><span style="font-size: 18px">x</span></span></p>')).toBe(
      '<p><span><span style="font-size:18px">x</span></span></p>',
    );
  });

  it("drops scripts, event handlers, images and javascript: links", () => {
    expect(
      sanitizeOutgoingHtml(
        '<p onclick="x()">a<script>alert(1)</script><img src="https://t.example/p.gif"><a href="javascript:alert(1)">b</a></p>',
      ),
    ).toBe("<p>a<a>b</a></p>");
  });

  it("keeps http(s) and mailto links", () => {
    expect(
      sanitizeOutgoingHtml('<p><a href="https://example.com" target="_blank">site</a></p>'),
    ).toBe('<p><a href="https://example.com">site</a></p>');
    expect(
      sanitizeOutgoingHtml('<p><a href="mailto:tomas@fennimoor.example">Tomas</a></p>'),
    ).toContain('href="mailto:tomas@fennimoor.example"');
  });

  it("trims the empty paragraphs an editor leaves at the end", () => {
    expect(sanitizeOutgoingHtml("<p>a</p><p></p><p><br></p>")).toBe("<p>a</p>");
    expect(isBlankHtml("<p></p>")).toBe(true);
  });
});

describe("htmlToText", () => {
  it("paragraphs, line breaks, lists and links", () => {
    const text = htmlToText(
      '<p>Olá Tomas,</p><p>linha 1<br />linha 2</p><ul><li><p>um</p></li><li><p>dois</p></li></ul><ol><li>a</li><li>b</li></ol><p>Ver <a href="https://example.com">site</a> ou <a href="https://x.example">https://x.example</a>.</p>',
    );
    expect(text).toBe(
      [
        "Olá Tomas,",
        "",
        "linha 1",
        "linha 2",
        "",
        "- um",
        "- dois",
        "",
        "1. a",
        "2. b",
        "",
        "Ver site (https://example.com) ou https://x.example.",
      ].join("\n"),
    );
  });

  it("quotes with > and decodes entities", () => {
    expect(htmlToText("<p>sim &amp; não</p><blockquote><p>a &lt;b&gt;</p></blockquote>")).toBe(
      "sim & não\n\n> a <b>",
    );
  });
});

describe("textToHtml", () => {
  it("escapes everything and keeps the lines", () => {
    expect(textToHtml("a <b>\nc\n\nd & e")).toBe("<p>a &lt;b&gt;<br />c</p><p>d &amp; e</p>");
  });
});

describe("assembleMessage", () => {
  it("body, then the signature, then the quoted original; the text twin matches", () => {
    const out = assembleMessage({
      html: "<p>Combinado.</p><p></p>",
      signatureHtml: "<p><strong>Alex Morgan</strong><br>Example Studio</p>",
      quote: {
        kind: "reply",
        intro: "Em 10/12/2026, Tomas <tomas@fennimoor.example> escreveu:",
        text: "Pode ser sexta?\n> antes",
      },
    });
    expect(out.html).toBe(
      [
        "<p>Combinado.</p>",
        "<div><p><strong>Alex Morgan</strong><br />Example Studio</p></div>",
        "<p>Em 10/12/2026, Tomas &lt;tomas@fennimoor.example&gt; escreveu:</p><blockquote><p>Pode ser sexta?<br />&gt; antes</p></blockquote>",
      ].join("\n"),
    );
    expect(out.text).toBe(
      "Combinado.\n\n-- \nAlex Morgan\nExample Studio\n\nEm 10/12/2026, Tomas <tomas@fennimoor.example> escreveu:\n> Pode ser sexta?\n>> antes",
    );
  });

  it("no signature, a forward block", () => {
    const out = assembleMessage({
      html: "<p>Segue.</p>",
      signatureHtml: "<p></p>",
      quote: {
        kind: "forward",
        intro: "---------- Mensagem reencaminhada ----------\nDe: Tomas",
        text: "Olá",
      },
    });
    expect(out.html).toBe(
      "<p>Segue.</p>\n<div><p>---------- Mensagem reencaminhada ----------<br />De: Tomas</p><p>Olá</p></div>",
    );
    expect(out.text).toBe("Segue.\n\n---------- Mensagem reencaminhada ----------\nDe: Tomas\nOlá");
  });
});

describe("a hostile body stays cheap", () => {
  it("deeply nested quotes and lists stop growing the text", () => {
    const lines = "a<br>".repeat(1000);
    const quoted = htmlToText("<blockquote>".repeat(250) + lines + "</blockquote>".repeat(250));
    expect(quoted.startsWith(">".repeat(20))).toBe(true);
    expect(quoted.length).toBeLessThan(40_000);
    const listed = htmlToText("<ul><li>".repeat(120) + lines + "</li></ul>".repeat(120));
    expect(listed.length).toBeLessThan(60_000);
  });

  it("drops the empty paragraphs at the end, and only there", () => {
    expect(sanitizeOutgoingHtml("<p>a</p><p></p><p>b</p><p> <br></p> <p></p>\n")).toBe(
      "<p>a</p><p></p><p>b</p>",
    );
    const started = performance.now();
    const many = "<p></p>".repeat(100_000);
    expect(sanitizeOutgoingHtml(`${many}x`)).toBe(`${many}x`);
    expect(sanitizeOutgoingHtml(many)).toBe("");
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
