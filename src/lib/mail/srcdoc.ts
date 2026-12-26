/**
 * Correio (ADR-0024 D3.3) — the document and sandbox for showing a message's HTML.
 * Pure, safe in the browser. Usage (part 2):
 *
 *   <iframe sandbox={MAIL_IFRAME_SANDBOX} srcDoc={buildSrcdoc(detail.sanitizedHtml)} … />
 *
 * React escapes the attribute value. Never use `src=` with a URL instead: the app's
 * `frame-ancestors 'none'` and `X-Frame-Options: DENY` would block it, and a srcdoc frame keeps the
 * parent's CSP as a second wall.
 */

/**
 * No `allow-scripts`, no `allow-same-origin`, no `allow-forms`. `allow-popups` only so that the
 * sanitiser's `target="_blank"` links open at all; `allow-popups-to-escape-sandbox` so the opened
 * page works normally (it gets no opener and no referrer: `rel="noopener noreferrer"`).
 */
export const MAIL_IFRAME_SANDBOX = "allow-popups allow-popups-to-escape-sandbox";

/**
 * Wraps sanitised body HTML in a full document: UTF-8, no referrer, readable defaults. Mail is
 * designed for a light page, so the frame is a light "paper" (system colours under
 * `color-scheme: light`, no brand token: third-party content, not the control room).
 */
export function buildSrcdoc(sanitizedHtml: string): string {
  return [
    "<!doctype html>",
    '<html><head><meta charset="utf-8">',
    '<meta name="referrer" content="no-referrer">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    "<style>",
    "html{color-scheme:light}",
    "body{margin:0;padding:16px;background:Canvas;color:CanvasText;font:14px/1.5 system-ui,sans-serif;word-wrap:break-word}",
    "img{max-width:100%;height:auto}",
    "table{max-width:100%}",
    "pre{white-space:pre-wrap}",
    "</style></head><body>",
    sanitizedHtml,
    "</body></html>",
  ].join("");
}
