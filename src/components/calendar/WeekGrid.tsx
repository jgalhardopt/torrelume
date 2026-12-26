/**
 * The week: seven columns from 60rem (`wide:`), the days one under another
 * below it (a phone reads the week day by day; an empty day is left out there, except today).
 * Each event sits on the day(s) it covers in the instance's zone (`eventsByDay`), so 00:30 is on its
 * own day even when the UTC date is the day before, across the clock changes too.
 * Hand-built; an event is a button that opens it.
 */
import { tr } from "@/i18n/calendar";
import { cx, FOCUS_RING } from "@/components/ui";
import {
  dayMonth,
  eventsByDay,
  timeLabel,
  weekdayShort,
  type CalendarEventView,
} from "@/lib/calendar/view";

export interface WeekGridProps<E extends CalendarEventView> {
  readonly days: readonly string[];
  readonly today: string;
  readonly events: readonly E[];
  readonly onOpen: (event: E) => void;
}

export function WeekGrid<E extends CalendarEventView>({
  days,
  today,
  events,
  onOpen,
}: WeekGridProps<E>) {
  const byDay = eventsByDay(events, days);
  return (
    <ol className="wide:grid-cols-7 wide:gap-2 grid gap-3" data-testid="week-grid">
      {days.map((day) => {
        const list = byDay.get(day) ?? [];
        const isToday = day === today;
        return (
          <li
            key={day}
            data-testid={`week-day-${day}`}
            aria-label={`${weekdayShort(day)}, ${dayMonth(day)}`}
            className={cx(
              "wide:block wide:min-h-24 wide:border-t wide:pt-2 border-border min-w-0",
              list.length === 0 && !isToday ? "hidden" : "block",
              isToday && "wide:border-teal",
            )}
          >
            <h3
              className={cx(
                "mb-1.5 flex items-baseline gap-1.5 text-xs",
                isToday ? "text-teal font-medium" : "text-text-muted",
              )}
            >
              <span>{weekdayShort(day)}</span>
              <span className="tabular-nums">{dayMonth(day)}</span>
              {isToday ? <span className="sr-only">{tr("(today)")}</span> : null}
            </h3>
            {list.length === 0 ? (
              isToday ? (
                <p className="text-text-muted wide:hidden text-xs">
                  {tr("Nothing scheduled today.")}
                </p>
              ) : null
            ) : (
              <ul className="space-y-1.5">
                {list.map((event) => {
                  const cancelled = event.status === "cancelled";
                  return (
                    <li key={event.id}>
                      <button
                        type="button"
                        data-testid="week-event"
                        data-event-id={event.id}
                        onClick={() => onOpen(event)}
                        className={cx(
                          "border-border bg-bg-elev hover:border-teal/60 flex w-full min-w-0 flex-col items-start rounded-control border px-2 py-1.5 text-left transition-colors",
                          FOCUS_RING,
                        )}
                      >
                        <span className="text-text-muted font-mono text-xs tabular-nums">
                          {timeLabel(event, day)}
                        </span>
                        <span
                          className={cx(
                            "text-data line-clamp-2 w-full break-words",
                            cancelled ? "text-text-muted line-through" : "text-text",
                          )}
                        >
                          {event.title}
                        </span>
                        {cancelled ? <span className="sr-only">{tr("(canceled)")}</span> : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </li>
        );
      })}
    </ol>
  );
}
