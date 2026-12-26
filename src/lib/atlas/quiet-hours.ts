/**
 * Quiet hours for Atlas (docs/00 §5.4).
 *
 * `ATLAS_QUIET_HOURS` is a `HH:MM-HH:MM` window in the instance's time zone (`APP_TIMEZONE`),
 * "23:00-08:00" when the variable is unset. Any other value that is not a window (`off`, an empty
 * window like `08:00-08:00`, a typo) means never quiet: a mistake must not silence alerts.
 *
 * The triage prompt gets the flag ("During quiet hours only production incidents are critical",
 * docs/02 §3) and the dispatch enforces it (`src/lib/atlas/service.ts`): a few alerts a night at
 * most, whatever the model says; the rest waits for the briefing.
 */
import { timeZone as instanceTimeZone } from "@/i18n/config";

/** The window when `ATLAS_QUIET_HOURS` is unset (`.env.example`). */
export const DEFAULT_QUIET_HOURS = "23:00-08:00";

export interface QuietHoursWindow {
  /** Minutes since local midnight, inclusive. */
  startMinutes: number;
  /** Minutes since local midnight, exclusive. */
  endMinutes: number;
  /** `23:00-08:00` wraps past midnight; `09:00-17:00` does not. */
  crossesMidnight: boolean;
}

const WINDOW_RE = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/;

function toMinutes(hour: number, minute: number): number | null {
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 24 || minute < 0 || minute > 59) return null;
  return (hour % 24) * 60 + minute;
}

/** Parses `"23:00-08:00"`; `null` for anything else, an empty window (`"08:00-08:00"`) included. */
export function parseQuietHours(spec: string | undefined | null): QuietHoursWindow | null {
  if (!spec) return null;
  const match = WINDOW_RE.exec(spec.trim());
  if (!match) return null;

  const startMinutes = toMinutes(Number(match[1]), Number(match[2]));
  const endMinutes = toMinutes(Number(match[3]), Number(match[4]));
  if (startMinutes === null || endMinutes === null) return null;
  if (startMinutes === endMinutes) return null;

  return {
    startMinutes,
    endMinutes,
    crossesMidnight: startMinutes > endMinutes,
  };
}

interface LocalParts {
  year: string;
  month: string;
  day: string;
  hour: string;
  minute: string;
  second: string;
}

function localParts(now: Date, timeZone: string): LocalParts {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  const bag: Record<string, string> = {};
  for (const part of formatter.formatToParts(now)) {
    if (part.type !== "literal") bag[part.type] = part.value;
  }
  return {
    year: bag["year"] ?? "1970",
    month: bag["month"] ?? "01",
    day: bag["day"] ?? "01",
    // `hourCycle: 'h23'` should never emit "24", but ICU versions have; normalise.
    hour: bag["hour"] === "24" ? "00" : (bag["hour"] ?? "00"),
    minute: bag["minute"] ?? "00",
    second: bag["second"] ?? "00",
  };
}

/** Minutes since local midnight in `timeZone` for the instant `now`. */
export function minutesOfLocalDay(now: Date, timeZone: string = instanceTimeZone()): number {
  const parts = localParts(now, timeZone);
  return Number(parts.hour) * 60 + Number(parts.minute);
}

/** Whether `minutes` falls inside the window, honouring a midnight wrap. */
export function isInWindow(minutes: number, window: QuietHoursWindow): boolean {
  return window.crossesMidnight
    ? minutes >= window.startMinutes || minutes < window.endMinutes
    : minutes >= window.startMinutes && minutes < window.endMinutes;
}

/**
 * Is `now` inside the quiet-hours window? `spec` is `ATLAS_QUIET_HOURS`, read at call time;
 * `DEFAULT_QUIET_HOURS` stands in only when it is unset or blank.
 */
export function isQuietHours(
  now: Date,
  spec: string | undefined = process.env.ATLAS_QUIET_HOURS,
  timeZone: string = instanceTimeZone(),
): boolean {
  const window = parseQuietHours(spec?.trim() ? spec : DEFAULT_QUIET_HOURS);
  if (!window) return false;
  return isInWindow(minutesOfLocalDay(now, timeZone), window);
}

/** `GMT+01:00` → `+01:00`; plain `GMT` → `+00:00`. */
function localOffset(now: Date, timeZone: string): string {
  const formatter = new Intl.DateTimeFormat("en-GB", { timeZone, timeZoneName: "longOffset" });
  const raw =
    formatter.formatToParts(now).find((part) => part.type === "timeZoneName")?.value ?? "GMT";
  const suffix = raw.replace("GMT", "").trim();
  if (suffix === "") return "+00:00";
  return suffix.length === 3 ? `${suffix}:00` : suffix;
}

/**
 * The instant as an offset-carrying ISO string in the instance's zone, e.g.
 * `2026-07-01T23:30:00+01:00`. `atlasPromptContextSchema.local_time` is
 * `z.iso.datetime({ offset: true })`, so the offset is mandatory.
 */
export function localIsoDateTime(now: Date, timeZone: string = instanceTimeZone()): string {
  const { year, month, day, hour, minute, second } = localParts(now, timeZone);
  return `${year}-${month}-${day}T${hour}:${minute}:${second}${localOffset(now, timeZone)}`;
}
