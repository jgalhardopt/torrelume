/**
 * The month: whole Monday-to-Sunday weeks as rows from 60rem (`wide:`), the days of
 * the months around it muted; below 60rem the month's days one under another, as the week grid
 * does on a phone (an empty day is left out there, except today, and so are the other months'
 * days). Each event sits on the day(s) it covers (`eventsByDay`), and is a button that opens
 * it, as in the week. A cell shows `MONTH_CELL_EVENTS` titles; the rest is a "+n" link to that
 * day's week. A phone shows every event of the day (it has the room).
 */
import { tr } from "@/i18n/calendar";
import Link from "next/link";

import { cx, FOCUS_RING } from "@/components/ui";
import {
  calendarHref,
  dayMonth,
  dayOfMonth,
  eventsByDay,
  monthOf,
  timeLabel,
  weekColumns,
  weekStart,
  weekdayShort,
  type CalendarEventView,
} from "@/lib/calendar/view";

/** How many titles a cell of the wide grid shows before "+n". */
export const MONTH_CELL_EVENTS = 3;

export interface MonthGridProps<E extends CalendarEventView> {
  /** The month shown (`YYYY-MM`). */
  readonly month: string;
  /** The grid's days (`monthGridDays(month)`): whole weeks, the months around it included. */
  readonly days: readonly string[];
  readonly today: string;
  readonly events: readonly E[];
  readonly onOpen: (event: E) => void;
}

export function MonthGrid<E extends CalendarEventView>({
  month,
  days,
  today,
  events,
  onOpen,
}: MonthGridProps<E>) {
  const byDay = eventsByDay(events, days);
  return (
    <div data-testid="month-grid">
      <div aria-hidden="true" className="wide:grid text-text-muted mb-1 hidden grid-cols-7 gap-2">
        {weekColumns().map((name) => (
          <span key={name} className="label">
            {name}
          </span>
        ))}
      </div>
      <ol className="wide:grid-cols-7 wide:gap-2 grid gap-3">
        {days.map((day) => {
          const list = byDay.get(day) ?? [];
          const isToday = day === today;
          const inMonth = monthOf(day) === month;
          const hidden = list.length - MONTH_CELL_EVENTS;
          return (
            <li
              key={day}
              data-testid={`month-day-${day}`}
              data-outside={inMonth ? undefined : "true"}
              aria-label={`${weekdayShort(day)}, ${dayMonth(day)}`}
              className={cx(
                "wide:block wide:min-h-24 wide:border-t wide:pt-1.5 border-border min-w-0",
                inMonth && (list.length > 0 || isToday) ? "block" : "hidden",
                isToday && "wide:border-teal",
                !inMonth && "wide:opacity-60",
              )}
            >
              <h3
                className={cx(
                  "mb-1 flex items-baseline gap-1.5 text-xs",
                  isToday ? "text-teal font-medium" : inMonth ? "text-text" : "text-text-muted",
                )}
              >
                <span className="wide:hidden">{weekdayShort(day)}</span>
                <span className="wide:hidden tabular-nums">{dayMonth(day)}</span>
                <span className="wide:inline hidden tabular-nums">{dayOfMonth(day)}</span>
                {isToday ? <span className="sr-only">{tr("(today)")}</span> : null}
              </h3>
              {list.length === 0 ? (
                isToday ? (
                  <p className="text-text-muted wide:hidden text-xs">
                    {tr("Nothing scheduled today.")}
                  </p>
                ) : null
              ) : (
                <ul className="wide:space-y-1 space-y-1.5">
                  {list.map((event, index) => {
                    const cancelled = event.status === "cancelled";
                    const time = timeLabel(event, day);
                    return (
                      <li
                        key={event.id}
                        className={index >= MONTH_CELL_EVENTS ? "wide:hidden" : undefined}
                      >
                        <button
                          type="button"
                          data-testid="month-event"
                          data-event-id={event.id}
                          title={`${time} · ${event.title}`}
                          onClick={() => onOpen(event)}
                          className={cx(
                            "border-border bg-bg-elev hover:border-teal/60 wide:border-0 wide:bg-transparent wide:px-1 wide:py-0.5 flex w-full min-w-0 flex-col items-start rounded-control border px-2 py-1.5 text-left transition-colors",
                            FOCUS_RING,
                          )}
                        >
                          <span className="text-text-muted wide:hidden font-mono text-xs tabular-nums">
                            {time}
                          </span>
                          <span
                            className={cx(
                              "text-data wide:text-xs w-full truncate",
                              cancelled
                                ? "text-text-muted line-through"
                                : inMonth
                                  ? "text-text"
                                  : "text-text-muted",
                            )}
                          >
                            {event.title}
                          </span>
                          {cancelled ? <span className="sr-only">{tr("(canceled)")}</span> : null}
                        </button>
                      </li>
                    );
                  })}
                  {hidden > 0 ? (
                    <li className="wide:block hidden">
                      <Link
                        href={calendarHref({ semana: weekStart(day) })}
                        scroll={false}
                        data-testid="month-more"
                        aria-label={tr("{hidden} more on {day}: view week", {
                          hidden,
                          day: dayMonth(day),
                        })}
                        className={cx(
                          "touch-hit text-text-muted hover:text-teal rounded-control px-1 text-xs tabular-nums",
                          FOCUS_RING,
                        )}
                      >
                        +{hidden}
                      </Link>
                    </li>
                  ) : null}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
