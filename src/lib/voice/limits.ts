/**
 * The call limits (docs/02 §11.1, ADR-0029 D6 + A2). Pure: the token route reads the
 * month's calls and hands them here.
 *
 * - The instance's time zone: a call counts in the day and the month it **started**.
 * - An ended call counts its server-measured `seconds` and its `cost_eur`; one ended without usage
 *   yet (by "Parar tudo", the sweep pending) counts at the upper bound, like an open call, which
 *   counts `max_seconds` and that many minutes at the upper-bound price. So two tabs cannot both
 *   start, and a call never under-counts before its usage arrives.
 * - Order: month → day (→ call, re-mint only). A new call's `max_seconds` is
 *   min(per-call limit, the day's seconds left, what the month's € left buys at the upper bound).
 */
import type { CallConfig } from "./config";
import { secondsForEur, upperBoundEur } from "./prices";
import { dayRange, monthRange } from "./time";

export interface CallUsageRow {
  readonly id: string;
  readonly started_at: string;
  readonly ended_at: string | null;
  readonly seconds: number | null;
  readonly max_seconds: number;
  readonly cost_eur: number | null;
}

/** Below this, a new call is refused (`day` / `month`): a call shorter than a minute is no call. */
export const MIN_CALL_SECONDS = 60;
/** `atlas_calls.max_seconds` check. */
export const MAX_CALL_SECONDS = 7200;

export interface UsageSoFar {
  readonly daySeconds: number;
  readonly monthEur: number;
}

/** What the calls started this day / month have used (open ones at their upper bound). */
export function usageSoFar(rows: readonly CallUsageRow[], now: Date, skipId?: string): UsageSoFar {
  const day = dayRange(now);
  const month = monthRange(now);
  let daySeconds = 0;
  let monthEur = 0;
  for (const row of rows) {
    if (row.id === skipId) continue;
    const started = Date.parse(row.started_at);
    if (Number.isNaN(started) || started < month.from.getTime() || started >= month.to.getTime())
      continue;
    const open = row.ended_at === null;
    const seconds = open ? row.max_seconds : (row.seconds ?? row.max_seconds);
    const eur = open || row.cost_eur === null ? upperBoundEur(row.max_seconds) : row.cost_eur;
    monthEur += eur;
    if (started >= day.from.getTime() && started < day.to.getTime()) daySeconds += seconds;
  }
  return { daySeconds, monthEur: Math.round(monthEur * 1e8) / 1e8 };
}

export type LimitVerdict =
  | {
      readonly ok: true;
      readonly maxSeconds: number;
      readonly daySecondsLeft: number;
      readonly monthEurLeft: number;
    }
  | { readonly ok: false; readonly limit: "day" | "month"; readonly resetsAt: string };

const round2 = (value: number) => Math.max(0, Math.round(value * 100) / 100);

/** A new call: month → day, then this call's `max_seconds`. */
export function checkNewCall(
  rows: readonly CallUsageRow[],
  config: Pick<CallConfig, "maxMinutes" | "dayMinutes" | "monthEur">,
  now: Date,
): LimitVerdict {
  const used = usageSoFar(rows, now);
  const monthLeftEur = config.monthEur - used.monthEur;
  const monthSeconds = secondsForEur(monthLeftEur);
  if (monthSeconds < MIN_CALL_SECONDS) {
    return { ok: false, limit: "month", resetsAt: monthRange(now).to.toISOString() };
  }
  const daySeconds = config.dayMinutes * 60 - used.daySeconds;
  if (daySeconds < MIN_CALL_SECONDS) {
    return { ok: false, limit: "day", resetsAt: dayRange(now).to.toISOString() };
  }
  const maxSeconds = Math.min(config.maxMinutes * 60, daySeconds, monthSeconds, MAX_CALL_SECONDS);
  return {
    ok: true,
    maxSeconds,
    daySecondsLeft: Math.max(0, daySeconds - maxSeconds),
    monthEurLeft: round2(monthLeftEur - upperBoundEur(maxSeconds)),
  };
}

/** What is left, with every call (this one included, at its bound) already counted. */
export function leftNow(
  rows: readonly CallUsageRow[],
  config: Pick<CallConfig, "dayMinutes" | "monthEur">,
  now: Date,
): { readonly daySecondsLeft: number; readonly monthEurLeft: number } {
  const used = usageSoFar(rows, now);
  return {
    daySecondsLeft: Math.max(0, config.dayMinutes * 60 - used.daySeconds),
    monthEurLeft: round2(config.monthEur - used.monthEur),
  };
}
