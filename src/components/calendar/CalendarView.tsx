"use client";

/**
 * ADR-0023: the `/calendario` page's client half: one view at a time
 * (`?vista=`): the week (Anterior / Hoje / Seguinte, `?semana=`), the month (same arrows, `?mes=`)
 * or the agenda list for the next 7, 30 or 90 days; "Novo evento", editing, "Cancelar evento"
 * behind a confirmation, and each event's invitation state with "Reenviar".
 *
 * A grid view shows only the grid and a list view only the list: the list's invitation state and
 * "Reenviar" are one click away in the event's dialog, and the page reads one span, not two.
 *
 * The server page reads the span of the view shown (cancelled included; the "Cancelados" chip
 * filters here). After a write the returned event replaces the local copy at once; the action's
 * `revalidatePath` and the Realtime subscription (`calendar_events`, as Aprovações does) bring the
 * server's list back, which re-seeds the local state. Everything is shown and entered in
 * the instance's zone, whatever zone the browser is in.
 *
 * An event's participants (contacts) and "Como correu?" live under the edit form
 * (`EventPeople`); "Novo evento" keeps the chosen people and writes them right after the event
 * exists. They are never part of the invitation.
 */
import { tr } from "@/i18n/calendar";
import { useIsOwner } from "@/components/people/viewer-context";
import { langTag } from "@/i18n/config";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { addEventParticipants } from "@/actions/crm-links";
import type { ContactHit } from "@/actions/crm";
import { useToast } from "@/components/shell/Toaster";
import {
  BUTTON,
  BUTTON_DANGER,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  Chip,
  EmptyState,
  ErrorState,
  PageHeader,
  cx,
} from "@/components/ui";
import { addDays } from "@/lib/calendar/time";
import {
  AGENDA_VISTA_DAYS,
  AGENDA_VISTA_SPAN,
  addMonths,
  agendaGroups,
  calendarHref,
  coversDay,
  dayMonthYear,
  eventSpan,
  isAgendaVista,
  monthGridDays,
  monthLabel,
  monthOf,
  monthStart,
  monthWords,
  timeLabel,
  visibleEvents,
  weekDays,
  weekLabel,
  type CalendarVista,
} from "@/lib/calendar/view";
import { flags } from "@/lib/flags";
import { safeAction } from "@/lib/safe-action";
import { createClient } from "@/lib/supabase/client";
import { ensureRealtimeAuth } from "@/lib/supabase/realtime-auth";
import { realtimeTopic } from "@/lib/supabase/realtime-topic";

import { AgendaList } from "./AgendaList";
import { CALENDAR_ACTIONS, type CalendarActions } from "./actions";
import { CalendarDialog } from "./CalendarDialog";
import { EventPeople, PendingPeople } from "./EventPeople";
import { EventForm } from "./EventForm";
import {
  emptyForm,
  formFromEvent,
  toCreateInput,
  toPatch,
  type EventFormValues,
} from "./form-model";
import { InviteStatus } from "./InviteStatus";
import { MonthGrid } from "./MonthGrid";
import type { CalendarEvent, ProjectOption, TaskRef } from "./types";
import { ViewSwitch } from "./ViewSwitch";
import { WeekGrid } from "./WeekGrid";

export interface CalendarViewProps {
  /** The view shown (`?vista=`, parsed). Default: the week. */
  readonly vista?: CalendarVista;
  /** Monday of the week shown (`YYYY-MM-DD`), for `semana`. */
  readonly weekStart: string;
  /** The month shown (`YYYY-MM`), for `mes`. Default: today's. */
  readonly month?: string;
  /** Today in the instance's zone, from the server (so the server render and hydration agree). */
  readonly today: string;
  /** The events of the view's span (`viewRange`), cancelled included. */
  readonly events: readonly CalendarEvent[];
  readonly projects: readonly ProjectOption[];
  /** Titles of the tasks the events link to, and of the `?task=` one. */
  readonly tasks: readonly TaskRef[];
  /** `?task=<id>` ("Marcar na agenda"): open "Novo evento" for it once. */
  readonly prefillTask?: TaskRef | null;
  /** The `?semana=` the page was opened with, kept when the `?task=` is dropped. */
  readonly weekParam?: string | null;
  /** The `?mes=` the page was opened with, kept likewise. */
  readonly monthParam?: string | null;
  /** A failed read: the error replaces the lists (never an empty agenda that is not true). */
  readonly loadError?: string | null;
  /**
   * False when the calendar has no mail server (`CALENDAR_SMTP_*`): the page is then an agenda and
   * says nothing about invitations. An event saved so far keeps its state for the day there is one.
   */
  readonly invites?: boolean;
  /** Why this server would not send an event's reminder (`reminderWarning`); null when it would. */
  readonly remindWarning?: string | null;
  readonly actions?: CalendarActions;
  /** Writes "Novo evento"'s participants once it exists (a stub in tests). */
  readonly addParticipants?: typeof addEventParticipants;
}

type Dialog =
  | { readonly kind: "create"; readonly initial: EventFormValues }
  | { readonly kind: "edit"; readonly id: string }
  | { readonly kind: "cancel"; readonly id: string };

const LOAD_ERROR_TITLE = tr("Could not load the calendar.");

export function CalendarView({
  vista = "semana",
  weekStart,
  month: monthProp,
  today,
  events,
  projects,
  tasks,
  prefillTask = null,
  weekParam = null,
  monthParam = null,
  loadError = null,
  invites = true,
  remindWarning = null,
  actions = CALENDAR_ACTIONS,
  addParticipants = addEventParticipants,
}: CalendarViewProps) {
  const router = useRouter();
  const toast = useToast();
  const [navigating, startNavigation] = useTransition();

  const month = monthProp ?? monthOf(today);

  // The server's list is authoritative: a new identity (refresh, navigation, revalidatePath)
  // drops the local copies of what this page wrote (the Aprovações pattern).
  const [seed, setSeed] = useState(events);
  const [local, setLocal] = useState<ReadonlyMap<string, CalendarEvent>>(new Map());
  if (seed !== events) {
    setSeed(events);
    setLocal(new Map());
  }
  const all = useMemo(() => {
    const byId = new Map<string, CalendarEvent>();
    for (const event of events) byId.set(event.id, event);
    for (const [id, event] of local) byId.set(id, event);
    return [...byId.values()];
  }, [events, local]);

  const [showCancelled, setShowCancelled] = useState(false);
  const shown = useMemo(() => visibleEvents(all, showCancelled), [all, showCancelled]);
  const cancelledCount = all.length - visibleEvents(all, false).length;

  // Kept from the first render: once `?task=` leaves the URL the server no longer sends it, and the
  // open form must still name the task it links to.
  // Making or changing an event mails an invitation to the owner's address, so other people read.
  const owner = useIsOwner();
  const [prefill] = useState(owner ? prefillTask : null);
  const [dialog, setDialog] = useState<Dialog | null>(() =>
    prefillTask === null || !owner
      ? null
      : {
          kind: "create",
          initial: emptyForm(today, {
            title: prefillTask.title.slice(0, 200),
            projectId: prefillTask.project_id,
            taskId: prefillTask.id,
          }),
        },
  );
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  /** "Novo evento"'s participants, written after the create. */
  const [pendingPeople, setPendingPeople] = useState<readonly ContactHit[]>([]);

  // "Marcar na agenda" opens the form once: the `?task=` leaves the URL, so a refresh or the
  // Realtime re-render does not open it again.
  const prefillDropped = useRef(false);
  useEffect(() => {
    if (prefillTask === null || prefillDropped.current) return;
    prefillDropped.current = true;
    router.replace(calendarHref({ vista, semana: weekParam, mes: monthParam }), { scroll: false });
  }, [prefillTask, vista, weekParam, monthParam, router]);

  // Events written by Atlas, the API or another tab refresh the page (Aprovações' effect).
  useEffect(() => {
    if (!flags.realtime) return;
    const supabase = createClient();
    let channel: ReturnType<typeof supabase.channel> | undefined;
    let active = true;
    const refresh = (): void => {
      if (active) router.refresh();
    };
    const subscribeNow = (): void => {
      if (!active) return;
      channel = supabase
        .channel(realtimeTopic("torrelume:calendar"))
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "calendar_events" },
          refresh,
        )
        .on(
          "postgres_changes",
          { event: "UPDATE", schema: "public", table: "calendar_events" },
          refresh,
        )
        .subscribe((status) => {
          if (status === "SUBSCRIBED") refresh();
        });
    };
    const auth = ensureRealtimeAuth(supabase);
    if (auth === null) subscribeNow();
    else void auth.then(subscribeNow);
    return () => {
      active = false;
      if (channel !== undefined) void supabase.removeChannel(channel);
    };
  }, [router]);

  // The days the grid shows (the week, or the month's whole weeks); the list views show none.
  const days =
    vista === "semana" ? weekDays(weekStart) : vista === "mes" ? monthGridDays(month) : [];
  const listDays = isAgendaVista(vista) ? AGENDA_VISTA_DAYS[vista] : 0;
  const find = (id: string): CalendarEvent | undefined => all.find((event) => event.id === id);
  const keep = (event: CalendarEvent): void =>
    setLocal((current) => new Map(current).set(event.id, event));

  function go(href: string): void {
    startNavigation(() => {
      router.push(href, { scroll: false });
    });
  }

  /** The new event's day: today when the view shows it, else the first day of the week or month. */
  function openCreate(): void {
    setFormError(null);
    const date =
      vista === "semana" && !days.includes(today)
        ? weekStart
        : vista === "mes" && monthOf(today) !== month
          ? monthStart(month)
          : today;
    setPendingPeople([]);
    setDialog({ kind: "create", initial: emptyForm(date) });
  }

  function openEdit(event: CalendarEvent): void {
    setFormError(null);
    setDialog({ kind: "edit", id: event.id });
  }

  function inviteNote(event: CalendarEvent, done: string): void {
    if (!invites) toast.success(done);
    else if (event.invite_status === "sent") toast.success(tr("{done} Invite sent.", { done }));
    else toast.error(tr("{done} The invite did not go out; use Resend.", { done }));
  }

  async function submit(values: EventFormValues): Promise<void> {
    if (dialog === null || dialog.kind === "cancel") return;
    setFormError(null);
    if (dialog.kind === "create") {
      setBusy(true);
      const result = await safeAction(() => actions.create(toCreateInput(values)));
      setBusy(false);
      if (!result.ok) {
        setFormError(result.error.message);
        return;
      }
      keep(result.event);
      setDialog(null);
      inviteNote(result.event, tr("Event created."));
      if (pendingPeople.length > 0) {
        const ids = pendingPeople.map((p) => p.id);
        const added = await safeAction(() => addParticipants(result.event.id, ids));
        if (!added.ok) {
          toast.error(
            tr("The event was created, but the participants were not. Open the event to add them."),
          );
        }
        setPendingPeople([]);
      }
      return;
    }
    const event = find(dialog.id);
    if (event === undefined) return;
    const patch = toPatch(event, values);
    if (patch === null) {
      setDialog(null);
      return;
    }
    setBusy(true);
    const result = await safeAction(() => actions.update({ id: event.id, patch }));
    setBusy(false);
    if (!result.ok) {
      setFormError(result.error.message);
      return;
    }
    keep(result.event);
    setDialog(null);
    if (result.invite === null) toast.success(tr("Event saved."));
    else inviteNote(result.event, tr("Event updated."));
  }

  async function confirmCancel(id: string): Promise<void> {
    setBusy(true);
    const result = await safeAction(() => actions.cancel(id));
    setBusy(false);
    if (!result.ok) {
      setFormError(result.error.message);
      return;
    }
    keep(result.event);
    setDialog(null);
    inviteNote(result.event, tr("Event canceled."));
  }

  async function resend(event: CalendarEvent): Promise<void> {
    setResending(event.id);
    const result = await safeAction(() => actions.resend(event.id));
    setResending(null);
    if (!result.ok) {
      toast.error(result.error.message);
      return;
    }
    keep(result.event);
    if (result.event.invite_status === "sent") toast.success(tr("Invite resent."));
    else toast.error(tr("The invite failed again. Try again later."));
  }

  const editing = dialog !== null && dialog.kind !== "create" ? find(dialog.id) : undefined;
  const agendaEmpty = agendaGroups(shown, today, listDays).length === 0;
  const gridDaysInView = vista === "mes" ? days.filter((day) => monthOf(day) === month) : days;
  const gridEmpty = shown.every((event) => !gridDaysInView.some((day) => coversDay(event, day)));

  const cancelledChip =
    cancelledCount > 0 ? (
      <Chip
        selected={showCancelled}
        count={cancelledCount}
        onClick={() => setShowCancelled(!showCancelled)}
      >
        {tr("Canceled")}
      </Chip>
    ) : null;

  return (
    <>
      <PageHeader
        title={tr("Calendar")}
        description={
          !owner
            ? tr("The events of your projects.")
            : invites
              ? tr("Your events. Each one is emailed to you as an invite.")
              : tr("Your events.")
        }
        actions={
          owner ? (
            <button type="button" className={BUTTON_PRIMARY} onClick={openCreate}>
              {tr("New event")}
            </button>
          ) : null
        }
      />

      <ViewSwitch current={vista} />

      {loadError !== null ? (
        <ErrorState
          framed
          title={LOAD_ERROR_TITLE}
          description={loadError === LOAD_ERROR_TITLE ? tr("Try again shortly.") : loadError}
          action={
            <button type="button" className={BUTTON} onClick={() => router.refresh()}>
              {tr("Try again")}
            </button>
          }
        />
      ) : vista === "semana" || vista === "mes" ? (
        <section aria-labelledby="calendar-grid" className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2
              id="calendar-grid"
              className="text-text mr-auto text-base font-semibold tabular-nums"
            >
              {vista === "semana" ? weekLabel(weekStart) : monthLabel(month)}
            </h2>
            {/* One item of the row: on a phone the three wrap together, never one of them alone. */}
            <div className="flex items-center gap-2" data-testid="calendar-steps">
              <button
                type="button"
                className={BUTTON_QUIET}
                aria-label={vista === "semana" ? tr("Previous week") : tr("Previous month")}
                onClick={() =>
                  go(
                    vista === "semana"
                      ? calendarHref({ semana: addDays(weekStart, -7) })
                      : calendarHref({ vista, mes: addMonths(month, -1) }),
                  )
                }
              >
                {tr("‹ Previous")}
              </button>
              <button type="button" className={BUTTON} onClick={() => go(calendarHref({ vista }))}>
                {tr("Today")}
              </button>
              <button
                type="button"
                className={BUTTON_QUIET}
                aria-label={vista === "semana" ? tr("Next week") : tr("Next month")}
                onClick={() =>
                  go(
                    vista === "semana"
                      ? calendarHref({ semana: addDays(weekStart, 7) })
                      : calendarHref({ vista, mes: addMonths(month, 1) }),
                  )
                }
              >
                {tr("Next ›")}
              </button>
            </div>
            {cancelledChip}
          </div>
          <div
            aria-busy={navigating}
            className={cx("transition-opacity", navigating && "opacity-50")}
          >
            {vista === "semana" ? (
              <WeekGrid days={days} today={today} events={shown} onOpen={openEdit} />
            ) : (
              <MonthGrid month={month} days={days} today={today} events={shown} onOpen={openEdit} />
            )}
            {gridEmpty ? (
              <p className="text-text-muted mt-2 text-sm" data-testid="grid-empty">
                {vista === "semana"
                  ? tr("Nothing scheduled this week.")
                  : tr("Nothing scheduled in {month}.", { month: monthWords(month) })}
              </p>
            ) : null}
          </div>
        </section>
      ) : (
        <section aria-labelledby="calendar-agenda" className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="calendar-agenda" className="text-text mr-auto text-base font-semibold">
              {tr("Next {value}", { value: AGENDA_VISTA_SPAN[vista] })}
            </h2>
            {cancelledChip}
          </div>
          {agendaEmpty ? (
            <EmptyState
              framed
              data-testid="agenda-empty"
              title={tr("Nothing scheduled in the next {value}", {
                value: AGENDA_VISTA_SPAN[vista],
              })}
              description={
                !owner
                  ? undefined
                  : invites
                    ? tr(
                        "Events you create here, or that Atlas schedules, appear in this list and in your calendar once you accept the invite.",
                      )
                    : tr("Events you create here, or that Atlas schedules, appear in this list.")
              }
              action={
                owner ? (
                  <button type="button" className={BUTTON_PRIMARY} onClick={openCreate}>
                    {tr("New event")}
                  </button>
                ) : undefined
              }
            />
          ) : (
            <AgendaList
              events={shown}
              today={today}
              days={listDays}
              projects={projects}
              tasks={tasks}
              resending={resending}
              invites={invites}
              onOpen={openEdit}
              onResend={(event) => void resend(event)}
            />
          )}
        </section>
      )}

      {dialog?.kind === "create" ? (
        <CalendarDialog label={tr("New event")} wide busy={busy} onClose={() => setDialog(null)}>
          <EventForm
            mode="create"
            initial={dialog.initial}
            projects={projects}
            tasks={prefill === null ? tasks : [...tasks, prefill]}
            busy={busy}
            serverError={formError}
            invites={invites}
            remindWarning={remindWarning}
            onSubmit={(values) => void submit(values)}
            onClose={() => setDialog(null)}
          />
          <PendingPeople people={pendingPeople} onChange={setPendingPeople} disabled={busy} />
        </CalendarDialog>
      ) : null}

      {dialog?.kind === "edit" && editing !== undefined && !owner ? (
        <CalendarDialog label={tr("Event")} busy={false} onClose={() => setDialog(null)}>
          <EventSummary
            event={editing}
            project={projects.find((project) => project.id === editing.project_id)?.name}
            onClose={() => setDialog(null)}
          />
        </CalendarDialog>
      ) : null}

      {dialog?.kind === "edit" && editing !== undefined && owner ? (
        <CalendarDialog label={tr("Edit event")} wide busy={busy} onClose={() => setDialog(null)}>
          {invites ? (
            <div className="flex flex-wrap items-center gap-2">
              <InviteStatus
                status={editing.invite_status}
                error={editing.invite_error}
                busy={resending === editing.id}
                onResend={() => void resend(editing)}
              />
            </div>
          ) : null}
          {editing.status === "cancelled" ? (
            <CancelledSummary event={editing} onClose={() => setDialog(null)} />
          ) : (
            <EventForm
              key={editing.id}
              mode="edit"
              initial={formFromEvent(editing)}
              projects={projects}
              tasks={tasks}
              busy={busy}
              serverError={formError}
              invites={invites}
              remindWarning={remindWarning}
              onSubmit={(values) => void submit(values)}
              onClose={() => setDialog(null)}
              onCancelEvent={() => {
                setFormError(null);
                setDialog({ kind: "cancel", id: editing.id });
              }}
            />
          )}
          <EventPeople key={editing.id} event={editing} projects={projects} />
        </CalendarDialog>
      ) : null}

      {dialog?.kind === "cancel" && editing !== undefined ? (
        <CalendarDialog
          label={tr("Cancel event")}
          role="alertdialog"
          testId="cancel-dialog"
          busy={busy}
          onClose={() => setDialog({ kind: "edit", id: editing.id })}
        >
          <h2 className="text-text text-base font-semibold">{tr("Cancel this event?")}</h2>
          <p className="text-text-muted text-sm">
            {invites
              ? tr(
                  "“{title}” leaves the calendar, and the cancellation is emailed so that it leaves your own calendar too.",
                  { title: editing.title },
                )
              : tr("“{title}” leaves the calendar.", { title: editing.title })}
          </p>
          {formError === null ? null : (
            <p role="alert" className="text-terracotta text-sm">
              {formError}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={BUTTON_DANGER}
              disabled={busy}
              onClick={() => void confirmCancel(editing.id)}
            >
              {busy ? tr("Canceling…") : tr("Cancel event")}
            </button>
            <button
              type="button"
              className={BUTTON}
              disabled={busy}
              onClick={() => setDialog({ kind: "edit", id: editing.id })}
            >
              {tr("Keep event")}
            </button>
          </div>
        </CalendarDialog>
      ) : null}
    </>
  );
}

/** An event as somebody who is not the owner opens it: what it is, no form. */
function EventSummary({
  event,
  project,
  onClose,
}: {
  event: CalendarEvent;
  project: string | undefined;
  onClose: () => void;
}) {
  const { first } = eventSpan(event);
  const cancelled = event.status === "cancelled";
  return (
    <div className="space-y-3" data-testid="event-summary">
      <h2 className={cx("text-text text-base font-semibold", cancelled && "line-through")}>
        {event.title}
      </h2>
      <p className="text-text-muted text-sm">
        {dayMonthYear(first)}, {timeLabel(event, first)}
        {cancelled ? ` (${tr("canceled")})` : null}
      </p>
      {project === undefined ? null : <p className="text-text-muted text-sm">{project}</p>}
      {event.location ? <p className="text-text text-sm">{event.location}</p> : null}
      {event.description_md ? (
        <p className="text-text text-sm wrap-anywhere whitespace-pre-line">
          {event.description_md}
        </p>
      ) : null}
      <button type="button" className={BUTTON} onClick={onClose}>
        {tr("Close")}
      </button>
    </div>
  );
}

/** A cancelled event opened from the list: what it was, no form (it cannot be edited). */
function CancelledSummary({ event, onClose }: { event: CalendarEvent; onClose: () => void }) {
  const { first } = eventSpan(event);
  return (
    <div className="space-y-3">
      <h2 className="text-text-muted text-base font-semibold line-through">{event.title}</h2>
      <p className="text-text-muted text-sm">
        {tr("Canceled. It was on {date}, {time}.", {
          date: dayMonthYear(first),
          time: timeLabel(event, first).toLocaleLowerCase(langTag()),
        })}
      </p>
      <button type="button" className={BUTTON} onClick={onClose}>
        {tr("Close")}
      </button>
    </div>
  );
}
