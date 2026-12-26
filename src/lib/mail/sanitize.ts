import "server-only";

/**
 * Correio (ADR-0024 D3) — the server-side sanitiser for third-party mail HTML.
 *
 * An allowlist, not a blocklist: only the tags and attributes below survive, every `on*` handler is
 * dropped (it is not in any list), and URLs are re-parsed with WHATWG `URL` (which strips the tabs,
 * newlines and control characters used to hide `java\tscript:`) before their scheme is checked.
 *
 *   - links: absolute `http`, `https`, `mailto` only; relative, protocol-relative and every other
 *     scheme lose the `href`. Kept links get `target="_blank" rel="noopener noreferrer"`.
 *   - images: `cid:` resolved from the message's own inline parts as a `data:` URL (raster types,
 *     ≤ 512 KB); `data:image/{png,jpeg,gif,webp,bmp}` kept; absolute http(s) **moved to
 *     `data-remote-src`** so nothing loads until the user asks (`revealRemoteImages`); anything else
 *     loses the `src`. `srcset` and the `background` attribute are not allowed at all.
 *   - CSS: no `<style>` element; the `style` attribute keeps only a property allowlist, and a value
 *     containing `url(`, `expression(`, `image-set(`, `attr(`, `var(`, `javascript:`, `behavior`,
 *     `-moz-binding`, `@import` or a backslash (CSS escapes) is dropped.
 *   - dropped with their content: script, style, title, svg, math, iframe, object, embed, template,
 *     noscript, textarea, select… Dropped, content kept: form, meta, base, link, everything unknown.
 *
 * The output still goes into `<iframe sandbox srcdoc>` (ADR-0024 D3.3): the sanitiser is the first
 * wall, the sandbox and the app's CSP the second and third.
 *
 * Cost: the parser looks through every open element at each closing tag, so a mail of unclosed tags
 * takes quadratic time on the event loop (280 KB froze the app for 25 s). `tooHeavyToSanitize` bounds
 * the size and the nesting before anything else runs; such a message is shown as text only. A `cid:`
 * image is copied into the output at every use, so the copies have a budget too.
 */
import { Parser, parseDocument } from "htmlparser2";
import sanitizeHtml from "sanitize-html";

export type InlineImage = { contentId: string; contentType: string; content: Uint8Array };

export type SanitizeContext = {
  /** The message's inline parts, for `cid:` images. */
  inlineImages?: InlineImage[];
};

export type SanitizedHtml = { html: string; remoteImageCount: number };

/**
 * `sanitizeEmailHtml`'s result: also the Content-IDs (normalised: no angle brackets, lower case) of
 * the inline parts the body actually shows, so the rest stay listed as attachments.
 */
export type SanitizedEmail = SanitizedHtml & { renderedContentIds: string[] };

export const MAX_INLINE_IMAGE_BYTES = 512 * 1024;
/** Characters of `data:` URLs written into one body, every use of an image counted. */
export const MAX_INLINED_CHARS = 12 * 1024 * 1024;
/** Markup characters a body may hold, embedded `data:` images left out of the count. */
export const MAX_MARKUP_CHARS = 1024 * 1024;
/** Characters a body may hold in all. */
export const MAX_HTML_CHARS = 12 * 1024 * 1024;
/** Elements open at once. Newsletters nest a few dozen tables; nothing real comes near this. */
export const MAX_HTML_DEPTH = 256;

const RASTER_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/bmp",
]);
const DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp|bmp);base64,[a-z0-9+/=\s]+$/i;
const LINK_SCHEMES = new Set(["http:", "https:", "mailto:"]);

const ALLOWED_TAGS = [
  "a",
  "abbr",
  "address",
  "b",
  "bdi",
  "bdo",
  "big",
  "blockquote",
  "br",
  "caption",
  "center",
  "cite",
  "code",
  "col",
  "colgroup",
  "dd",
  "del",
  "dfn",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "font",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "ins",
  "kbd",
  "li",
  "mark",
  "ol",
  "p",
  "pre",
  "q",
  "s",
  "samp",
  "small",
  "span",
  "strike",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "tt",
  "u",
  "ul",
  "var",
  "wbr",
];

const NON_TEXT_TAGS = [
  "script",
  "style",
  "textarea",
  "option",
  "noscript",
  "title",
  "svg",
  "math",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "template",
  "noembed",
  "noframes",
  "xmp",
  "select",
  "button",
  "audio",
  "video",
  "canvas",
];

const CELL_ATTRS = [
  "align",
  "valign",
  "width",
  "height",
  "bgcolor",
  "colspan",
  "rowspan",
  "nowrap",
];

const ALLOWED_ATTRIBUTES: sanitizeHtml.IOptions["allowedAttributes"] = {
  "*": ["style", "align", "dir", "lang", "title"],
  a: ["href", "name", "target", "rel"],
  img: ["src", "alt", "width", "height", "border", "data-remote-src"],
  table: ["width", "border", "cellpadding", "cellspacing", "bgcolor", "align", "role"],
  td: CELL_ATTRS,
  th: CELL_ATTRS,
  tr: ["align", "valign", "bgcolor", "height"],
  col: ["width", "span", "align", "valign"],
  colgroup: ["width", "span"],
  font: ["color", "face", "size"],
  ol: ["start", "type"],
  ul: ["type"],
  li: ["value"],
  hr: ["width", "size", "noshade", "color"],
};

// A CSS value with none of the ways to fetch, run or hide something, and nothing that could end the
// declaration early (`;`, braces, a comment, a line break inside a string).
const SAFE_CSS_VALUE =
  /^(?![\s\S]*(?:[\\;{}\r\n\f]|\/\*|url\s*\(|expression\s*\(|image-set\s*\(|image\s*\(|attr\s*\(|var\s*\(|env\s*\(|javascript\s*:|vbscript\s*:|behaviou?r|-moz-binding|@import))[\s\S]{0,200}$/i;

const STYLE_PROPERTIES = [
  "color",
  "background-color",
  "font",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "font-variant",
  "text-align",
  "text-decoration",
  "text-transform",
  "text-indent",
  "line-height",
  "letter-spacing",
  "word-spacing",
  "white-space",
  "word-break",
  "overflow-wrap",
  "vertical-align",
  "direction",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "border",
  "border-top",
  "border-right",
  "border-bottom",
  "border-left",
  "border-color",
  "border-style",
  "border-width",
  "border-radius",
  "border-collapse",
  "border-spacing",
  "width",
  "min-width",
  "max-width",
  "height",
  "min-height",
  "max-height",
  "display",
  "table-layout",
  "list-style-type",
  "float",
  "clear",
  "overflow",
];

const ALLOWED_STYLES: sanitizeHtml.IOptions["allowedStyles"] = {
  "*": Object.fromEntries(STYLE_PROPERTIES.map((p) => [p, [SAFE_CSS_VALUE]])),
};

/** Parses an absolute URL; null for relative, protocol-relative or unparsable input. */
function absoluteUrl(raw: string | undefined): URL | null {
  if (!raw) return null;
  const value = raw.trim();
  if (value.startsWith("//")) return null;
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export function normaliseCid(cid: string): string {
  return cid.trim().replace(/^<|>$/g, "").toLowerCase();
}

/** The `data:` URL of an inline part, built when the body asks for it; undefined past the budget. */
type CidLookup = (cid: string) => string | undefined;

const NO_CIDS: CidLookup = () => undefined;

function inlineDataUrls(images: InlineImage[] | undefined): CidLookup {
  const parts = new Map<string, { type: string; content: Uint8Array }>();
  for (const img of images ?? []) {
    const type = img.contentType.toLowerCase().split(";")[0]!.trim();
    if (!RASTER_TYPES.has(type) || img.content.byteLength > MAX_INLINE_IMAGE_BYTES) continue;
    parts.set(normaliseCid(img.contentId), { type, content: img.content });
  }
  const urls = new Map<string, string>();
  let used = 0;
  return (cid) => {
    let url = urls.get(cid);
    if (url === undefined) {
      const part = parts.get(cid);
      if (!part) return undefined;
      url = `data:${part.type};base64,${Buffer.from(part.content).toString("base64")}`;
      urls.set(cid, url);
    }
    if (used + url.length > MAX_INLINED_CHARS) return undefined;
    used += url.length;
    return url;
  };
}

class TooDeep extends Error {}

/** Opens and closes only; stops at the first element past the limit, so it is linear itself. */
function nestsTooDeep(html: string): boolean {
  let depth = 0;
  const parser = new Parser({
    onopentagname: () => {
      depth += 1;
      if (depth > MAX_HTML_DEPTH) throw new TooDeep();
    },
    onclosetag: () => {
      depth -= 1;
    },
  });
  try {
    parser.end(html);
    return false;
  } catch (err) {
    if (err instanceof TooDeep) return true;
    throw err;
  }
}

/** True when sanitising this body could hold the event loop: too long, or nested too deep. */
export function tooHeavyToSanitize(html: string): boolean {
  if (html.length > MAX_HTML_CHARS) return true;
  if (html.length > MAX_MARKUP_CHARS) {
    const markup = html.replace(/data:image\/[a-z+]{1,10};base64,[a-z0-9+/=]*/gi, "");
    if (markup.length > MAX_MARKUP_CHARS) return true;
  }
  return nestsTooDeep(html);
}

/**
 * The words of a body that is too heavy to sanitise: tags cut out in one pass, never parsed as a
 * tree. Plain text, only ever shown as text.
 */
export function roughText(html: string, max = MAX_MARKUP_CHARS): string {
  const lower = html.toLowerCase();
  let out = "";
  let at = 0;
  while (at < html.length && out.length < max) {
    const open = html.indexOf("<", at);
    if (open < 0) {
      out += html.slice(at);
      break;
    }
    out += html.slice(at, open);
    const hidden = /^<(script|style|title|head)\b/.exec(lower.slice(open, open + 8))?.[1];
    const from = hidden === undefined ? open : lower.indexOf(`</${hidden}`, open);
    if (from < 0) break;
    const close = html.indexOf(">", from);
    if (close < 0) break;
    if (/^<\/?(p|div|br|tr|li|h[1-6]|table)\b/.test(lower.slice(open, open + 8))) out += "\n";
    at = close + 1;
  }
  const root = parseDocument(out.slice(0, max), { decodeEntities: true });
  const text = root.children.map((node) => ("data" in node ? node.data : "")).join("");
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line, i, all) => line !== "" || (i > 0 && all[i - 1] !== ""))
    .join("\n")
    .trim();
}

type Mode =
  | { kind: "hold"; rendered: Set<string> }
  | { kind: "reveal"; build: (remoteUrl: string) => string | null };

function options(mode: Mode, cids: CidLookup): sanitizeHtml.IOptions {
  return {
    allowedTags: ALLOWED_TAGS,
    allowedAttributes: ALLOWED_ATTRIBUTES,
    allowedStyles: ALLOWED_STYLES,
    nonTextTags: NON_TEXT_TAGS,
    disallowedTagsMode: "discard",
    // The transforms below already vetted every href/src; these are the library's own second check.
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: { img: ["data", "http", "https"] },
    allowedSchemesAppliedToAttributes: ["href", "src", "cite"],
    allowProtocolRelative: false,
    allowedClasses: {},
    allowVulnerableTags: false,
    enforceHtmlBoundary: false,
    parseStyleAttributes: true,
    transformTags: {
      // A line break between words of a value is ordinary; as a space it cannot break out of a string.
      "*": (tagName, attribs) =>
        attribs.style === undefined || !/[\r\n\f]/.test(attribs.style)
          ? { tagName, attribs }
          : { tagName, attribs: { ...attribs, style: attribs.style.replace(/[\r\n\f]+/g, " ") } },
      a: (tagName, attribs) => {
        const { href, ...rest } = attribs;
        const url = absoluteUrl(href);
        if (!url || !LINK_SCHEMES.has(url.protocol)) {
          const { target: _t, rel: _r, ...kept } = rest;
          return { tagName, attribs: kept };
        }
        return {
          tagName,
          attribs: { ...rest, href: url.href, target: "_blank", rel: "noopener noreferrer" },
        };
      },
      img: (tagName, attribs) => {
        const { src, "data-remote-src": held, ...rest } = attribs;
        if (mode.kind === "reveal") {
          // Second pass over our own output: only a held image changes.
          const remote = absoluteUrl(held);
          if (remote && (remote.protocol === "https:" || remote.protocol === "http:")) {
            const built = mode.build(remote.href);
            if (built) return { tagName, attribs: { ...rest, src: built } };
            return { tagName, attribs: { ...rest, "data-remote-src": remote.href } };
          }
          return { tagName, attribs: src && DATA_IMAGE.test(src) ? { ...rest, src } : rest };
        }
        const value = (src ?? "").trim();
        if (/^cid:/i.test(value)) {
          const cid = normaliseCid(value.slice(4));
          const data = cids(cid);
          if (data) mode.rendered.add(cid);
          return { tagName, attribs: data ? { ...rest, src: data } : rest };
        }
        if (/^data:/i.test(value)) {
          return { tagName, attribs: DATA_IMAGE.test(value) ? { ...rest, src: value } : rest };
        }
        const url = absoluteUrl(value);
        if (url && (url.protocol === "https:" || url.protocol === "http:")) {
          return { tagName, attribs: { ...rest, "data-remote-src": url.href } };
        }
        return { tagName, attribs: rest };
      },
    },
  };
}

function countHeld(html: string): number {
  return (html.match(/<img\b[^>]*\sdata-remote-src="/gi) ?? []).length;
}

/** Sanitises a message's HTML body. Remote images are held back (`data-remote-src`) and counted. */
export function sanitizeEmailHtml(html: string, ctx: SanitizeContext = {}): SanitizedEmail {
  const rendered = new Set<string>();
  const out = sanitizeHtml(
    html,
    options({ kind: "hold", rendered }, inlineDataUrls(ctx.inlineImages)),
  );
  return { html: out, remoteImageCount: countHeld(out), renderedContentIds: [...rendered] };
}

/**
 * "Mostrar imagens": rewrites every held image through `build`. The panel's builder returns a
 * `data:` URL the server fetched itself (`images.ts`, ADR-0024 D3.5): the sandboxed frame has an
 * opaque origin and would send no session cookie to a proxy route. `build` returning null leaves
 * that image held. Input must be `sanitizeEmailHtml` output; it is sanitised again anyway.
 */
export function revealRemoteImages(
  sanitizedHtml: string,
  build: (remoteUrl: string) => string | null,
): SanitizedHtml {
  const out = sanitizeHtml(sanitizedHtml, options({ kind: "reveal", build }, NO_CIDS));
  return { html: out, remoteImageCount: countHeld(out) };
}
