/**
 * Correio — file names of received attachments, and the headers for `GET /api/mail/attachment`.
 * Pure; kept out of the route file, which may only export route fields.
 */
import { tr } from "@/i18n/mail";

/** Marks that reorder text: with one, `invoice\u202Efdp.exe` reads as `invoiceexe.pdf`. */
const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** The name a sender gave a file, without control characters, text-direction marks or broken characters. */
export function cleanFilename(name: string | null | undefined): string {
  return (name ?? "")
    .replace(BIDI_CONTROLS, "")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, "_")
    .replace(/\p{Surrogate}/gu, "_")
    .trim();
}

/** RFC 6266: an ASCII fallback plus the UTF-8 name. Quotes, slashes and controls never pass. */
export function contentDisposition(filename: string): string {
  const clean =
    cleanFilename(filename)
      .replace(/["\\/]/g, "_")
      .trim() || tr("attachment");
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(clean)}`;
}
