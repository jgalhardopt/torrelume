/**
 * Presentation helpers for a project note (docs/01 §9.10).
 *
 * Pure and framework-free so the notes panel and its tests can both use them, and so a
 * server component can render the same string the browser will.
 */
import { tr } from "@/i18n/work";
import { formatDateTimeCompact } from "@/lib/format";
import { normaliseTags } from "./tags";

export interface NoteTimestamp {
  /** "just now", "5 min ago", "3 h ago", "2 d ago" — or the absolute date past a week. */
  readonly relative: string;
  /** Always the full date and time, for the `title` attribute beside the relative one. */
  readonly absolute: string;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;

/**
 * A note's `created_at` / `updated_at` as the pair the UI shows: a relative phrase for the recent
 * past (which is where notes live — "5 min ago" is the answer to "is this current?") and the
 * absolute stamp for everything else and for the tooltip.
 *
 * `now` is a parameter rather than a `Date.now()` read so the caller controls it: a server render
 * and the hydration that follows must produce the same string, and a test must not depend on the
 * wall clock. A timestamp in the future (clock skew between two hosts) reads as
 * "just now" instead of a negative number.
 *
 * An unparseable string is returned as-is rather than rendered as "Invalid Date": the value came
 * from Postgres and being wrong about the formatting is better than hiding the content.
 */
export function formatNoteTimestamp(iso: string, now: Date | number = Date.now()): NoteTimestamp {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return { relative: iso, absolute: iso };

  const absolute = formatDateTimeCompact(at);
  const elapsed = (typeof now === "number" ? now : now.getTime()) - at.getTime();

  if (elapsed < MINUTE) return { relative: tr("just now"), absolute };
  if (elapsed < HOUR)
    return { relative: tr("{value} min ago", { value: Math.floor(elapsed / MINUTE) }), absolute };
  if (elapsed < DAY)
    return { relative: tr("{value} h ago", { value: Math.floor(elapsed / HOUR) }), absolute };
  if (elapsed < WEEK)
    return { relative: tr("{value} d ago", { value: Math.floor(elapsed / DAY) }), absolute };

  return { relative: absolute, absolute };
}

/**
 * The tag input's parser: one field, any of the three separators people actually use.
 *
 * `"a, b #c"` → `["a", "b", "c"]`. Commas, whitespace and `#` prefixes all mean "next tag", so
 * the field accepts a pasted hashtag list, a comma-separated one, or a typed sentence of words
 * without the user having to know which the field wanted. The result goes through the same
 * `normaliseTags` every writer applies, so what the field previews is what Postgres stores.
 */
export function parseTagsInput(input: string | null | undefined): string[] {
  if (typeof input !== "string" || input.trim().length === 0) return [];
  return normaliseTags(input.split(/[,\n\r\t ]+/));
}
