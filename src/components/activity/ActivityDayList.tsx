import { tr } from "@/i18n/pages";
import { MetaGroup, MetaText, SectionLabel, cx } from "@/components/ui";
import { dayHeading, groupByDay, type FeedItem } from "@/lib/activity/feed";
import { actorLabel, eventLabel, formatDateTime, formatTime, isKnownEventType } from "@/lib/format";

/**
 * The Atividade log, grouped by Lisbon calendar day: one component for the
 * `/activity` page and the Sala's Atividade block, so the two cannot drift (they had: one gave
 * the time a full-date title and one did not).
 *
 * One row per event: the time; who did what to which task (`actorLabel`, `eventLabel`); the
 * detail; the project. `heading` is the level of the day headings under the surface's own title
 * (the page's h1 → h2, the Sala block's h2 → h3).
 */
export interface ActivityDayListProps {
  readonly items: readonly FeedItem[];
  readonly now: Date;
  readonly heading: "h2" | "h3";
  readonly testId: string;
  readonly className?: string;
}

export function ActivityDayList({ items, now, heading, testId, className }: ActivityDayListProps) {
  return (
    <div className={cx("flex flex-col", className)} data-testid={testId}>
      {groupByDay(items).map((day) => {
        const title = dayHeading(day.key, now);
        return (
          <section key={day.key} aria-label={title}>
            <SectionLabel as={heading}>{title}</SectionLabel>
            <ul className="divide-border border-border mt-2 divide-y border-t">
              {day.items.map((item) => {
                const known = isKnownEventType(item.type);
                return (
                  <li
                    key={item.id}
                    className="grid grid-cols-[3rem_1fr] gap-x-3 py-3"
                    data-testid="activity-item"
                  >
                    <time
                      dateTime={item.created_at}
                      title={formatDateTime(item.created_at)}
                      className="text-text-muted text-data pt-px font-mono tabular-nums"
                    >
                      {formatTime(item.created_at)}
                    </time>
                    <div className="min-w-0">
                      {/* The sentence is pt-PT only: an unknown type reads "registou um
                          evento" here, and its raw id sits apart on the line below. */}
                      <p className="text-text text-sm" data-testid="activity-sentence">
                        <span className="font-medium">
                          {item.actor_name ?? actorLabel(item.actor)}
                        </span>{" "}
                        {eventLabel(item.type)}
                        {item.task_title === null ? null : (
                          <>
                            {" "}
                            <span className="text-text-muted">{item.task_title}</span>
                          </>
                        )}
                      </p>
                      {item.detail === null ? null : (
                        <p className="text-text-muted text-data mt-0.5 line-clamp-2">
                          {item.detail}
                        </p>
                      )}
                      {item.project_name === null && known ? null : (
                        <MetaGroup as="p" className="mt-0.5">
                          {item.project_name === null ? null : (
                            <MetaText size="xs" label={tr("in")}>
                              {item.project_name}
                            </MetaText>
                          )}
                          {known ? null : (
                            // A type with no pt-PT verb yet is named as what it
                            // is, an id: muted mono, outside the sentence.
                            <MetaText
                              size="xs"
                              mono
                              label={tr("type")}
                              title={tr("Event type with no readable name yet")}
                            >
                              <span data-testid="activity-raw-type">{item.type}</span>
                            </MetaText>
                          )}
                        </MetaGroup>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
