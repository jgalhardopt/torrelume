import { tr } from "@/i18n/pages";
import Link from "next/link";

import { EmptyState, cx } from "@/components/ui";
import type { AgendaTodayEvent, AgendaTodaySection } from "@/lib/calendar/briefing";
import type { BlockResult } from "@/lib/sala/queries";

import { BLOCK_BODY, Block, BlockError, ROW_LINK } from "./Block";
import { MailUnreadRow } from "./MailUnreadRow";

/** Rows shown before "mais N na Agenda". */
export const TODAY_ROWS = 6;

export type EventMoment = "past" | "now" | "later";

/** Over, under way, or still to come at `now`. An all-day event is "now" all day. */
export function eventMoment(event: AgendaTodayEvent, now: string): EventMoment {
  if (event.all_day) return "now";
  const at = Date.parse(now);
  if (Date.parse(event.ends_at) <= at) return "past";
  if (Date.parse(event.starts_at) <= at) return "now";
  return "later";
}

function EventRow({ event, now }: { readonly event: AgendaTodayEvent; readonly now: string }) {
  const moment = eventMoment(event, now);
  return (
    <li>
      <Link
        href="/calendario"
        data-testid="sala-today-event"
        data-moment={moment}
        className={cx(ROW_LINK, "flex min-h-11 items-baseline gap-3 px-4 py-2.5")}
      >
        <span
          className={cx(
            "w-28 shrink-0 font-mono text-xs tabular-nums",
            moment === "past" ? "text-text-muted/80" : "text-text-muted",
          )}
        >
          {event.time_pt}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span
            className={cx(
              "text-data line-clamp-2",
              moment === "past" ? "text-text-muted" : "text-text",
            )}
          >
            {/* Teal: under way, the day flowing (docs/03). */}
            {moment === "now" && !event.all_day ? (
              <span className="text-teal mr-2 text-xs font-medium">{tr("now")}</span>
            ) : null}
            {event.title}
          </span>
          {event.location === null || event.location === "" ? null : (
            <span className="text-text-muted truncate text-xs">{event.location}</span>
          )}
        </span>
      </Link>
    </li>
  );
}

/**
 * "Hoje", the first block of the Sala: today's agenda
 * (Lisbon) and the unread mail, so the phone opens on what the day holds. Past events stay,
 * muted; an event under way says "agora". Each row opens the Agenda.
 */
export function TodayBlock({
  result,
  now,
}: {
  readonly result: BlockResult<AgendaTodaySection>;
  readonly now: string;
}) {
  const more = result.ok ? Math.max(0, result.data.total - TODAY_ROWS) : 0;
  return (
    <Block
      id="today"
      title={tr("Today")}
      aside={
        <Link href="/calendario" className="text-teal text-data hover:underline">
          {tr("Open Calendar")}
        </Link>
      }
    >
      <div className={BLOCK_BODY}>
        {!result.ok ? (
          <BlockError what={tr("today's calendar")} testId="sala-today-error" />
        ) : result.data.events.length === 0 ? (
          <EmptyState
            data-testid="sala-today-empty"
            className="py-5"
            title={tr("No events today")}
            description={tr("Today's Calendar events show up here.")}
          />
        ) : (
          <ul className="divide-border divide-y">
            {result.data.events.slice(0, TODAY_ROWS).map((event) => (
              <EventRow key={event.id} event={event} now={now} />
            ))}
            {more > 0 ? (
              <li>
                <Link
                  href="/calendario"
                  data-testid="sala-today-more"
                  className={cx(
                    ROW_LINK,
                    "text-text-muted text-data flex min-h-11 items-center px-4",
                  )}
                >
                  {tr("{more} more in Calendar", { more })}
                </Link>
              </li>
            ) : null}
          </ul>
        )}
        <MailUnreadRow />
      </div>
    </Block>
  );
}
