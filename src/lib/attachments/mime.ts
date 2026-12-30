/**
 * The pure half of task attachments (ADR-0008 §4).
 *
 * Shared by the Server Action and the browser panel on purpose: the extension the object name
 * gets, the size the upload is refused at and the label the row falls back to all have to agree
 * on both sides, or a file passes the client check and dies at the bucket.
 *
 * A pick that the app does not take fails here, before any round trip. What the *store* takes is a
 * shorter list (`20261227000166_after_the_review.sql`): nothing that a browser would run. So a web page or an
 * SVG that somebody attaches is stored as plain text (`storedMime`), and saved under its own name.
 */

import { formatNumber } from "@/lib/format";

/** Same 10 MB backstop the bucket enforces. */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

const EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  "image/webp": "webp",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/avif": "avif",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "text/html": "html",
};

/** `image/png; charset=x` → `image/png`. */
export const baseMime = (mime: string): string => mime.toLowerCase().split(";")[0]?.trim() ?? "";

/**
 * `application/pdf` → `pdf`. Anything unknown collapses to `bin`: the result becomes part of an
 * object name, so it must never carry a `/`, a `.` or a `..`.
 */
export function extensionForMime(mime: string): string {
  return EXTENSION_BY_MIME[baseMime(mime)] ?? "bin";
}

/** Images, texts and PDF. */
export function isAllowedAttachmentMime(mime: string): boolean {
  const base = baseMime(mime);
  return base.startsWith("image/") || base.startsWith("text/") || base === "application/pdf";
}

export const isImageMime = (mime: string): boolean => baseMime(mime).startsWith("image/");

/** What a browser shows without running anything in it. SVG and HTML can carry script. */
const INLINE_MIMES: ReadonlySet<string> = new Set([
  "image/webp",
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/avif",
  "image/gif",
  "application/pdf",
]);

/** The bucket's `allowed_mime_types`. Never a type that can carry script. */
export const STORED_MIMES: ReadonlySet<string> = new Set([
  ...INLINE_MIMES,
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/octet-stream",
]);

/** The type a file is stored under. The attachment's row keeps the one it came with. */
export function storedMime(mime: string): string {
  const base = baseMime(mime);
  if (STORED_MIMES.has(base)) return base;
  return base.startsWith("text/") || base === "image/svg+xml"
    ? "text/plain"
    : "application/octet-stream";
}

/**
 * The file name to download an attachment under, or `null` when it may open in a tab. Only the short
 * list above opens; the rest, and a file of unknown type, is saved, never displayed.
 */
export function forcedDownloadName(
  mime: string | null,
  label: string | null,
  storagePath: string,
): string | null {
  // The whole value, not its first half: a browser reads "image/png;x,text/html" as HTML.
  if (INLINE_MIMES.has((mime ?? "").trim().toLowerCase())) return null;
  const objectName = storagePath.split("/").at(-1) ?? "file";
  const name = attachmentLabel(label, objectName);
  const extension = objectName.includes(".") ? `.${objectName.split(".").at(-1)}` : "";
  return /\.[a-z0-9]{1,8}$/i.test(name) ? name : `${name}${extension}`;
}

/**
 * A single glyph per family. Deliberately text, not an icon font or an inline sprite: the panel
 * renders it inside a monospace badge, and docs/03 keeps the chrome to type and one accent.
 */
export function glyphForMime(mime: string | null | undefined): string {
  const base = baseMime(mime ?? "");
  if (base.startsWith("image/")) return "IMG";
  if (base === "application/pdf") return "PDF";
  if (base.startsWith("text/")) return "TXT";
  if (base.startsWith("audio/")) return "AUD";
  if (base.startsWith("video/")) return "VID";
  return "FIC";
}

const UNITS = ["B", "KB", "MB", "GB"] as const;

/** `1536` → "1.5 KB" ("1,5 KB" in Portuguese), like every other number in the UI. */
export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "—";

  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }

  const rounded = unit === 0 ? String(Math.round(value)) : formatNumber(value, 1);
  return `${rounded} ${UNITS[unit]}`;
}

/**
 * What to show when the user gave no label. A file keeps its name; an image with neither falls
 * back to a generic word rather than to the uuid the object is named after.
 */
export function attachmentLabel(label: string | null | undefined, fallback: string): string {
  const trimmed = (label ?? "").trim();
  return trimmed.length > 0 ? trimmed : fallback;
}
