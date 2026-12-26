/**
 * ADR-0028 D1, D2 — the formatted mail the owner writes, made safe and given a plain-text twin.
 *
 * The browser's editor (Tiptap) sends HTML. Nothing from the browser is trusted: the server keeps
 * an outgoing allowlist (paragraphs, line breaks, bold, italic, underline, strikethrough, lists,
 * quotes, links, and a `span` whose style is one of the fonts or sizes below), then writes the
 * `text/plain` alternative itself. The signature and the quoted original are added here too, so
 * the message the owner sees in the editor is only what he wrote (`assembleMessage`).
 *
 * Fonts are the email-safe stacks every client renders the same; sizes are three fixed values.
 * Anything else in a `style` attribute is dropped.
 */
import type { ChildNode, Element, Text } from "domhandler";
import { parseDocument } from "htmlparser2";
import sanitizeHtml from "sanitize-html";

import { MAIL_FONTS, MAIL_SIZES, type QuoteBlock } from "./compose-options";

export { MAIL_FONTS, MAIL_SIZES, type QuoteBlock } from "./compose-options";

export const SIGNATURE_MAX = 20_000;
export const MAIL_HTML_MAX = 1_000_000;

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A declared value may come back with or without spaces after the commas, or with double quotes. */
const fontPattern = (value: string) =>
  new RegExp(
    `^${escapeRe(value)
      .replace(/,\\? ?/g, ",\\s*")
      .replace(/'/g, `['"]`)}$`,
    "i",
  );

const ALLOWED_FONTS = MAIL_FONTS.map((f) => fontPattern(f.value));
const ALLOWED_SIZES = MAIL_SIZES.map((s) => new RegExp(`^${escapeRe(s.value)}$`));

const OUTGOING: sanitizeHtml.IOptions = {
  allowedTags: [
    "p",
    "br",
    "strong",
    "em",
    "u",
    "s",
    "ul",
    "ol",
    "li",
    "blockquote",
    "a",
    "span",
    "div",
  ],
  allowedAttributes: { a: ["href"], span: ["style"] },
  allowedStyles: { span: { "font-family": ALLOWED_FONTS, "font-size": ALLOWED_SIZES } },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesAppliedToAttributes: ["href"],
  allowProtocolRelative: false,
  transformTags: { b: "strong", i: "em", strike: "s", del: "s", h1: "p", h2: "p", h3: "p" },
  disallowedTagsMode: "discard",
  // `script`/`style` contents are dropped with the tag, never kept as text.
  nonTextTags: ["script", "style", "textarea", "option", "noscript", "title", "head"],
};

/** The browser's HTML, reduced to what a sent mail may hold. Empty paragraphs at the end go. */
export function sanitizeOutgoingHtml(html: string): string {
  return withoutTrailingBlanks(sanitizeHtml(html, OUTGOING));
}

/** From the end backwards: one pattern for the whole tail retries from every paragraph (quadratic). */
function withoutTrailingBlanks(html: string): string {
  let end = html.trimEnd().length;
  while (html.endsWith("</p>", end)) {
    const open = html.lastIndexOf("<p>", end - 4);
    if (open < 0 || !/^(?:\s|<br \/>)*$/.test(html.slice(open + 3, end - 4))) break;
    end = html.slice(0, open).trimEnd().length;
  }
  return html.slice(0, end).trim();
}

/** True when the sanitised HTML holds no visible text. */
export function isBlankHtml(html: string): boolean {
  return htmlToText(html).trim().length === 0;
}

/**
 * The `text/plain` twin of sanitised HTML: paragraphs separated by a blank line, `- ` / `1. ` for
 * list items, `> ` for quotes, links as `text (url)` when the text is not the url itself.
 */
export function htmlToText(html: string): string {
  return renderBlocks(parseDocument(html, { decodeEntities: true }).children)
    .join("\n\n")
    .trim();
}

const BLOCK_TAGS = new Set(["p", "div", "ul", "ol", "li", "blockquote"]);

/**
 * Quotes and lists nested deeper than this keep their text but gain no further `> ` or indent:
 * every level adds to every line, so a received mail of 250 quotes turned 250 KB into 60 MB.
 */
const MAX_PREFIX_LEVELS = 20;

/** One string per block; inline runs between blocks become their own block. */
function renderBlocks(nodes: readonly ChildNode[], level = 0): string[] {
  const out: string[] = [];
  let inline = "";
  const flush = () => {
    const text = inline
      .split("\n")
      .map((line) => line.replace(/\s+/g, " ").trim())
      .join("\n")
      .trim();
    if (text !== "") out.push(text);
    inline = "";
  };
  for (const node of nodes) {
    if (node.type === "text") {
      inline += (node as Text).data.replace(/\s+/g, " ");
      continue;
    }
    if (node.type !== "tag" && node.type !== "script" && node.type !== "style") continue;
    const el = node as Element;
    const name = el.name.toLowerCase();
    if (name === "br") {
      inline += "\n";
    } else if (!BLOCK_TAGS.has(name)) {
      inline += renderInline(el);
    } else {
      flush();
      const block = renderBlock(el, level);
      if (block.trim() !== "") out.push(block);
    }
  }
  flush();
  return out;
}

function renderInline(el: Element): string {
  if (el.name === "br") return "\n";
  if (el.name === "script" || el.name === "style") return "";
  const text = el.children
    .map((child) =>
      child.type === "text"
        ? (child as Text).data.replace(/\s+/g, " ")
        : child.type === "tag"
          ? renderInline(child as Element)
          : "",
    )
    .join("");
  if (el.name === "a") {
    const href = el.attribs.href ?? "";
    const plainHref = href.replace(/^mailto:/, "");
    if (href !== "" && text.trim() !== href && text.trim() !== plainHref)
      return `${text} (${plainHref})`;
  }
  return text;
}

function renderBlock(el: Element, level: number): string {
  const name = el.name.toLowerCase();
  const prefixes = name === "ul" || name === "ol" || name === "blockquote";
  if (prefixes && level >= MAX_PREFIX_LEVELS) return renderBlocks(el.children, level).join("\n");
  if (name === "ul" || name === "ol") {
    let index = 0;
    return el.children
      .filter((child): child is Element => child.type === "tag" && (child as Element).name === "li")
      .map((li) => {
        index += 1;
        const marker = name === "ol" ? `${index}. ` : "- ";
        const lines = renderBlocks(li.children, level + 1)
          .join("\n")
          .split("\n");
        return lines.map((line, i) => (i === 0 ? `${marker}${line}` : `  ${line}`)).join("\n");
      })
      .join("\n");
  }
  if (name === "blockquote") {
    return renderBlocks(el.children, level + 1)
      .join("\n\n")
      .split("\n")
      .map((line) => (line === "" ? ">" : line.startsWith(">") ? `>${line}` : `> ${line}`))
      .join("\n");
  }
  return renderBlocks(el.children, level).join(name === "li" ? "\n" : "\n\n");
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text (the quoted original) as HTML paragraphs, every character escaped. */
export function textToHtml(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((para) => `<p>${escapeHtml(para).replace(/\n/g, "<br />")}</p>`)
    .join("");
}

/**
 * The message as sent: what the owner wrote, his signature (`-- ` in the text twin, the RFC 3676
 * separator), then the original: a `blockquote` for a reply, a plain block for a forward.
 */
export function assembleMessage(input: {
  readonly html: string;
  readonly signatureHtml?: string | null;
  readonly quote?: QuoteBlock | null;
}): { html: string; text: string } {
  const body = sanitizeOutgoingHtml(input.html);
  const signature = input.signatureHtml ? sanitizeOutgoingHtml(input.signatureHtml) : "";
  const parts = [body];
  const textParts = [htmlToText(body)];

  if (signature !== "" && !isBlankHtml(signature)) {
    parts.push(`<div>${signature}</div>`);
    textParts.push(`-- \n${htmlToText(signature)}`);
  }
  if (input.quote) {
    const intro = textToHtml(input.quote.intro);
    const original = textToHtml(input.quote.text);
    parts.push(
      input.quote.kind === "reply"
        ? `${intro}<blockquote>${original}</blockquote>`
        : `<div>${intro}${original}</div>`,
    );
    const quoted =
      input.quote.kind === "reply"
        ? input.quote.text
            .replace(/\r\n/g, "\n")
            .split("\n")
            .map((line) => (line.startsWith(">") ? `>${line}` : `> ${line}`))
            .join("\n")
        : input.quote.text;
    textParts.push(`${input.quote.intro}\n${quoted}`);
  }
  return {
    html: parts.filter((p) => p !== "").join("\n"),
    text: textParts.filter((p) => p.trim() !== "").join("\n\n"),
  };
}
