/**
 * The next days (7, 30 or 90; 30 by default), grouped by
 * day, only the days that have something.
 * Each row: the time, the title, where, the project or task it belongs to, the invitation's state
 * (with "Reenviar" when the mail is not known to have gone) and "Editar".
 */
import { tr } from "@/i18n/calendar";
import Link from "next/link";

import { BUTTON_QUIET, MetaGroup, MetaText, cx } from "@/components/ui";
import { AGENDA_DAYS, agendaDayLabel, agendaGroups, timeLabel } from "@/lib/calendar/view";

import { InviteStatus } from "./InviteStatus";
import type { CalendarEvent, ProjectOption, TaskRef } from "./types";

export interface AgendaListProps {
  readonly events: readonly CalendarEvent[];
  readonly today: string;
  /** How many days from today the list covers. */
  readonly days?: number;
  readonly projects: readonly ProjectOption[];
  readonly tasks: readonly TaskRef[];
  /** Id of the event whose invite is being resent. */
  readonly resending: string | null;
  /** False when no mail server is set for the calendar: no invitation state to show. */
  readonly invites?: boolean;
  readonly onOpen: (event: CalendarEvent) => void;
  readonly onResend: (event: CalendarEvent) => void;
}

/** The task's deep link (the list with its project panel and the task open). */
export function taskHref(task: TaskRef): string {
  return task.project_id === null
    ? `/?view=list&task=${task.id}`
    : `/?view=list&project=${task.project_id}&task=${task.id}`;
}

export function AgendaList({
  events,
  today,
  days = AGENDA_DAYS,
  projects,
  tasks,
  resending,
  invites = true,
  onOpen,
  onResend,
}: AgendaListProps) {
  const groups = agendaGroups(events, today, days);
  if (groups.length === 0) return null;
  return (
    <div className="space-y-5" data-testid="agenda-list">
      {groups.map((group) => (
        <section key={group.day} aria-label={agendaDayLabel(group.day, today)}>
          <h3
            className={cx(
              "mb-2 text-sm font-medium",
              group.day === today ? "text-teal" : "text-text",
            )}
          >
            {agendaDayLabel(group.day, today)}
          </h3>
          <ul className="divide-border border-border divide-y border-y">
            {group.events.map((event) => {
              const project = projects.find((p) => p.id === event.project_id);
              const task = tasks.find((t) => t.id === event.task_id);
              const cancelled = event.status === "cancelled";
              return (
                <li
                  key={event.id}
                  data-testid="agenda-event"
                  data-event-id={event.id}
                  className="flex flex-wrap items-center gap-x-3 gap-y-1.5 py-2.5"
                >
                  <span className="text-text-muted w-24 shrink-0 font-mono text-xs tabular-nums">
                    {timeLabel(event, group.day)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p
                      className={cx(
                        "text-data break-words",
                        cancelled ? "text-text-muted line-through" : "text-text",
                      )}
                    >
                      {event.title}
                      {cancelled ? <span className="sr-only"> {tr("(canceled)")}</span> : null}
                    </p>
                    {event.location || project || task ? (
                      <MetaGroup className="mt-0.5">
                        {event.location ? (
                          <MetaText label={tr("at")}>{event.location}</MetaText>
                        ) : null}
                        {project ? <MetaText label={tr("project")}>{project.name}</MetaText> : null}
                        {task ? (
                          <Link
                            className="text-text-muted hover:text-teal text-xs underline"
                            href={taskHref(task)}
                          >
                            {task.title}
                          </Link>
                        ) : null}
                      </MetaGroup>
                    ) : null}
                  </div>
                  {invites ? (
                    <InviteStatus
                      status={event.invite_status}
                      error={event.invite_error}
                      busy={resending === event.id}
                      onResend={() => onResend(event)}
                    />
                  ) : null}
                  <button type="button" className={BUTTON_QUIET} onClick={() => onOpen(event)}>
                    {cancelled ? tr("View", undefined, "verb") : tr("Edit")}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
