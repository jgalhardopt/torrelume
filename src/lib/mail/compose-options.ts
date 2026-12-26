/**
 * ADR-0028 D1 — the composer's font and size menus and the quote shape, shared by the
 * browser's editor and the server's sanitiser. Kept apart from `compose-html.ts` so the editor does
 * not ship the sanitiser and the HTML parser to the browser.
 */

/** The font menu: label → CSS `font-family` value, exactly as the editor writes it. */
import { tr } from "@/i18n/mail";
export const MAIL_FONTS = [
  { label: "Arial", value: "Arial, Helvetica, sans-serif" },
  { label: "Georgia", value: "Georgia, serif" },
  { label: "Times New Roman", value: "'Times New Roman', Times, serif" },
  { label: "Verdana", value: "Verdana, Geneva, sans-serif" },
  { label: "Courier New", value: "'Courier New', Courier, monospace" },
] as const;

/** The size menu: label → CSS `font-size`. "Normal" is the default and writes nothing. */
export const MAIL_SIZES = [
  { label: tr("Small"), value: "13px" },
  { label: "Normal", value: "15px" },
  { label: tr("Large"), value: "18px" },
] as const;

/** The original under a reply or a forward: an intro line and its plain text. */
export type QuoteBlock = {
  readonly kind: "reply" | "forward";
  /** "On 10 Dec 2026, 10:00, Tomas <tomas@fennimoor.example> wrote:" or the forward header lines. */
  readonly intro: string;
  readonly text: string;
};
