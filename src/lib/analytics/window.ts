/**
 * The analytics window is a URL param, not a constant.
 *
 * The page used to be fixed at 30 days. The selector offers the three windows that are cheap to
 * read (the approvals and Atlas reads are bounded by it), and anything else in `?dias=` falls
 * back to the default so a crafted URL cannot widen an unbounded read.
 */

export const WINDOW_DAYS_OPTIONS = [7, 30, 90] as const;

export type WindowDays = (typeof WINDOW_DAYS_OPTIONS)[number];

export const DEFAULT_WINDOW_DAYS: WindowDays = 30;

/** `?dias=` — pt-PT for the unit the labels print. */
export const WINDOW_QUERY_PARAM = "dias";

export function parseWindowDays(raw: string | undefined): WindowDays {
  const value = Number(raw);
  return (WINDOW_DAYS_OPTIONS as readonly number[]).includes(value)
    ? (value as WindowDays)
    : DEFAULT_WINDOW_DAYS;
}

/** The href for one option: the default stays canonical (`/analytics`, no param). */
export function windowHref(days: WindowDays): string {
  return days === DEFAULT_WINDOW_DAYS ? "/analytics" : `/analytics?${WINDOW_QUERY_PARAM}=${days}`;
}
