/**
 * Durations and deadline phrases, in the instance's language.
 *
 * One rule for every length of time the UI prints: minutes under an hour, hours under 48 h,
 * days from 48 h on. Always rounded down, so a countdown never promises more time than there
 * is ("3 d left" with 3 d 23 h left) and an overdue task never reads as later than it is.
 * Long delays are in days: "1305 h overdue" would leave the reader to divide by 24.
 *
 *   formatSpan(90 * 60_000)      → "1 h"
 *   formatSpan(54 * DAY)         → "54 d"
 *   formatDeadline(deadline, now) → { label: "3 d left" | "54 d overdue" | …, overdue }
 */
import { tr } from "@/i18n/format";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Days take over from hours at this length (48 h → "2 d", 47 h → "47 h"). */
export const DAYS_FROM_MS = 48 * HOUR;

/**
 * A length of time, unsigned: "less than 1 min", "20 min", "5 h", "3 d". Negative input is
 * treated as its absolute value; a non-finite one returns "—".
 */
export function formatSpan(ms: number): string {
  if (!Number.isFinite(ms)) return "—";
  const abs = Math.abs(ms);
  if (abs < MINUTE) return tr("less than 1 min");
  if (abs < HOUR) return `${Math.floor(abs / MINUTE)} min`;
  if (abs < DAYS_FROM_MS) return `${Math.floor(abs / HOUR)} h`;
  return `${Math.floor(abs / DAY)} d`;
}

/**
 * `formatSpan` for a value in hours (the analytics cycle times are hours). `null` → "—".
 */
export function formatHours(hours: number | null | undefined): string {
  if (hours === null || hours === undefined || !Number.isFinite(hours)) return "—";
  return formatSpan(hours * HOUR);
}

export interface DeadlinePhrase {
  /** The whole phrase: "3 d left", "1 h left", "less than 1 min left", "54 d overdue". */
  readonly label: string;
  /** Only the length: "3 d", "54 d" (for a badge that adds its own word or icon). */
  readonly span: string;
  readonly overdue: boolean;
  /** deadline − now, in ms (negative once overdue). */
  readonly remainingMs: number;
}

export interface DeadlineOptions {
  /**
   * Grammatical gender of the thing that is late, for the languages that have one (Portuguese):
   * feminine for a task (the default), masculine for a deadline or a project.
   */
  readonly gender?: "f" | "m";
}

function toMs(value: string | number | Date): number {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  return Date.parse(value);
}

/** True when the span is exactly one unit ("1 h", "1 d"), so the verb is singular. */
function isOne(span: string): boolean {
  return /^1 /.test(span);
}

/**
 * The deadline label for `deadline` as seen at `now`. Returns `null` when there is no deadline
 * (or it does not parse), so the caller renders nothing (docs/03 §4, "nothing empty is
 * rendered"). Overdue starts strictly after the deadline, as `DeadlineBar` always had it.
 */
export function formatDeadline(
  deadline: string | number | Date | null | undefined,
  now: string | number | Date,
  options: DeadlineOptions = {},
): DeadlinePhrase | null {
  if (deadline === null || deadline === undefined || deadline === "") return null;
  const deadlineMs = toMs(deadline);
  const nowMs = toMs(now);
  if (!Number.isFinite(deadlineMs) || !Number.isFinite(nowMs)) return null;

  const remainingMs = deadlineMs - nowMs;
  const overdue = remainingMs < 0;

  if (overdue) {
    // At least one minute late: "less than 1 min overdue" says nothing useful.
    const span = formatSpan(Math.max(MINUTE, -remainingMs));
    const label = tr("{span} overdue", { span }, options.gender === "m" ? "masculine" : undefined);
    return { label, span, overdue, remainingMs };
  }

  const span = formatSpan(remainingMs);
  const single = remainingMs < MINUTE || isOne(span);
  const label = tr("{span} left", { span }, single ? "one" : undefined);
  return { label, span, overdue, remainingMs };
}
