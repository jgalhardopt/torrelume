/**
 * How the Sentinela page writes money, time and tone, in the instance's language. Dates and times are
 * shown in the instance's time zone; the € budget windows are UTC days and months (the
 * gateway resets its budgets at 00:00 UTC), and the page labels them so (`MONTH_UTC`; the labels read "Hoje (UTC)" and "Este mês (UTC)").
 */
import { timeZone } from "@/i18n/config";
import { tr } from "@/i18n/sentinel";
import type { MandateStatus } from "@/lib/contracts/mandate";
import { formatDate, formatDateTime, formatMoney, formatRelative, formatTime } from "@/lib/format";
import type { Tone } from "@/lib/sentinel/overview";

/** Euros through the kit: "12,50 €", "< 0,01 €" for sub-cent spend, "0,00 €" for zero. */
export const eur = (value: number): string => formatMoney(value);

/** The budget windows' names on the page: the gateway's UTC day and month. */
export const MONTH_UTC = tr("month (UTC)");
/** The instance's time zone in words, for a label: "Lisbon", "New York", "UTC". */
export function zoneLabel(zone: string = timeZone()): string {
  const city = (zone.split("/").at(-1) ?? zone).replaceAll("_", " ");
  return city === "Lisbon" ? tr("Lisbon") : city;
}

/** What the clock shows in `zone` when the UTC day begins, in winter and in summer time. */
function utcMidnightIn(zone: string, year: number): { standard: string; summer: string } {
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const minutes = (time: string): number => {
    const [hour = 0, minute = 0] = time.split(":").map(Number);
    // As an offset from UTC, so that 19:00 (-5 h) is before 20:00 (-4 h) and both before 01:00.
    const total = hour * 60 + minute;
    return total > 14 * 60 ? total - 24 * 60 : total;
  };
  const [first = "", second = ""] = [0, 6]
    .map((month) => clock.format(Date.UTC(year, month, 1)))
    .sort((a, b) => minutes(a) - minutes(b));
  return { standard: first, summer: second };
}

/** Why the page says UTC (a tooltip next to the labels), with the hour that is for the owner. */
export function utcWindowsNote(
  zone: string = timeZone(),
  year: number = new Date().getUTCFullYear(),
): string {
  const { standard, summer } = utcMidnightIn(zone, year);
  const city = zoneLabel(zone);
  if (summer === standard) {
    return standard === "00:00"
      ? tr("Budgets count the day and month in UTC, like the gateway: the day starts at 00:00 UTC.")
      : tr(
          "Budgets count the day and month in UTC, like the gateway: the day starts at 00:00 UTC ({time} in {city}).",
          { time: standard, city },
        );
  }
  return standard === "00:00"
    ? tr(
        "Budgets count the day and month in UTC, like the gateway: the day starts at 00:00 UTC ({time} in {city} in summer).",
        { time: summer, city },
      )
    : tr(
        "Budgets count the day and month in UTC, like the gateway: the day starts at 00:00 UTC ({time} in {city}, {summer} in summer).",
        { time: standard, city, summer },
      );
}
export const UTC_WINDOWS_NOTE = utcWindowsNote();

/** "63%" in English, "63 %" in Portuguese. */
export const percent = (value: number): string => tr("{value}%", { value: Math.round(value) });

/** Where the optional parts of this page (the sentinel, the gateway) are explained. */
export const SETUP_DOC = "docs/self-hosting.md#sentinel";

export const dateTime = (iso: string): string => formatDateTime(iso);
export const dateOnly = (iso: string): string => formatDate(iso);
export const timeOnly = (iso: string): string => formatTime(iso);

/** "há 3 min", "há 2 h", "há 4 d" (past) or "daqui a 2 h" (future), from a fixed `now`. */
export const relative = (iso: string, now: Date): string => formatRelative(iso, now);

/** Whole days until `iso` (negative when past). */
export function daysUntil(iso: string, now: Date): number {
  return Math.floor((Date.parse(iso) - now.getTime()) / 86_400_000);
}

export const TONE_TEXT: Readonly<Record<Tone, string>> = {
  teal: "text-teal",
  orange: "text-orange",
  terracotta: "text-terracotta",
  muted: "text-text-muted",
};

export const TONE_BG: Readonly<Record<Tone, string>> = {
  teal: "bg-teal",
  orange: "bg-orange",
  terracotta: "bg-terracotta",
  muted: "bg-text-muted/50",
};

export const STATUS_LABEL: Readonly<Record<MandateStatus, string>> = {
  active: tr("active", undefined, "state"),
  paused: tr("paused", undefined, "state"),
  revoked: tr("revoked", undefined, "state"),
  expired: tr("expired", undefined, "state"),
};

export const STATUS_CLASS: Readonly<Record<MandateStatus, string>> = {
  active: "border-teal/40 bg-teal/10 text-teal",
  paused: "border-orange/50 bg-orange/10 text-orange",
  revoked: "border-border text-text-muted line-through",
  expired: "border-border border-dashed text-text-muted",
};

/** Why a mandate is paused, in words (the kill switch writes `kill_switch`). */
export function pausedReasonLabel(reason: string | null): string | null {
  if (reason === null) return null;
  if (reason === "kill_switch") return tr("Stop everything button");
  return reason;
}

/**
 * How a mandate is paid for, in words (a kind, not a status: plain text, never a pill — ADR-0022
 * D4). The title says what the word means.
 */
// `voice` (migration 122) is the Atlas call's meter and never a mandate's (the database refuses it);
// it is labelled only so the record stays total over the enum.
export const METER_LABEL: Readonly<Record<"api" | "subscription" | "voice", string>> = {
  api: tr("Paid by API (€)"),
  subscription: tr("Subscription"),
  voice: tr("Voice (€)"),
};
export const METER_TITLE: Readonly<Record<"api" | "subscription" | "voice", string>> = {
  api: tr("Each model call counts toward this mandate's budget in euros."),
  subscription: tr("Uses the agent's subscription; no cost in euros per call."),
  voice: tr("Voice calls with Atlas, in euros."),
};

export const CHIP =
  "inline-flex shrink-0 items-center gap-1 rounded-control border px-1.5 py-0.5 text-xs";

export const PANEL = "panel rounded-panel p-4 sm:p-6";
export const PANEL_TITLE = "text-text text-base font-semibold";
export const EYEBROW = "label";
