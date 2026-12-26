"use client";

/**
 * ADR-0027 A2 — an agenda event's people:
 *
 *   - "Participantes": who the meeting is with (contacts of `/contactos`), found by name or email
 *     and removed with ×. torrelume's record only: they are never invitation attendees, nothing is
 *     mailed to them;
 *   - "Como correu?": once the event is over, the call/meeting form (`LogInteractionForm`)
 *     prefilled as a meeting at the event's start, its length, its title, its participants and its
 *     project; saved, it shows in the project's Conversas in place of the bare agenda line.
 *
 * `PendingPeople` is the same picker for "Novo evento", where the event has no id yet: the choice
 * is kept here and written right after the event is created (`CalendarView`).
 */
import { tr } from "@/i18n/calendar";
import { useCallback, useEffect, useId, useState } from "react";

import {
  addEventParticipants,
  listEventLinks,
  removeEventParticipant,
  type EventMeeting,
} from "@/actions/crm-links";
import { searchContacts, type ContactHit } from "@/actions/crm";
import { LogInteractionForm } from "@/components/crm/LogInteractionForm";
import {
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  cx,
  FIELD,
  FIELD_LABEL,
  SectionLabel,
} from "@/components/ui";
import { formatDateTimeShort } from "@/lib/format";
import { eventDurationMin, eventHasEnded } from "@/lib/crm/links";
import { safeAction } from "@/lib/safe-action";

import type { CalendarEvent, ProjectOption } from "./types";

const ROW = cx(BUTTON_QUIET, "control-sm");
const SEARCH_DELAY_MS = 250;

/** Name and, when known, the organisation: "Tomas Fennimoor · Fennimoor Ferries". */
const personLabel = (c: ContactHit): string =>
  c.organization_name ? `${c.name} · ${c.organization_name}` : c.name;

/** The search box: people whose name or email contains what the owner types, not already chosen. */
function ContactSearch({
  exclude,
  disabled,
  onPick,
}: {
  readonly exclude: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onPick: (hit: ContactHit) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<readonly ContactHit[]>([]);

  useEffect(() => {
    const q = query.trim();
    if (q.length === 0) return;
    let live = true;
    const timer = setTimeout(() => {
      void safeAction(() => searchContacts(q)).then((r) => {
        if (live) setHits(r.ok ? r.contacts : []);
      });
    }, SEARCH_DELAY_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);

  const shown = query.trim().length === 0 ? [] : hits.filter((h) => !exclude.has(h.id));
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className={FIELD_LABEL}>
        {tr("Add person")}
      </label>
      <input
        id={id}
        className={FIELD}
        value={query}
        disabled={disabled}
        maxLength={80}
        autoComplete="off"
        placeholder={tr("Name or email")}
        onChange={(e) => setQuery(e.target.value)}
      />
      {shown.length > 0 ? (
        <ul className="flex flex-wrap gap-1" aria-label={tr("People found")}>
          {shown.map((hit) => (
            <li key={hit.id}>
              <button
                type="button"
                className={ROW}
                disabled={disabled}
                onClick={() => {
                  onPick(hit);
                  setQuery("");
                  setHits([]);
                }}
              >
                + {personLabel(hit)}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function PeopleList({
  people,
  disabled,
  onRemove,
}: {
  readonly people: readonly ContactHit[];
  readonly disabled: boolean;
  readonly onRemove: (hit: ContactHit) => void;
}) {
  if (people.length === 0) {
    return <p className="text-text-muted text-sm">{tr("No participants yet.")}</p>;
  }
  return (
    <ul className="flex flex-wrap gap-2" aria-label={tr("Participants")}>
      {people.map((p) => (
        <li
          key={p.id}
          className="border-border text-text inline-flex items-center gap-1 rounded-control border px-2 py-0.5 text-sm"
        >
          {personLabel(p)}
          <button
            type="button"
            className={ROW}
            disabled={disabled}
            aria-label={tr("Remove {name}", { name: p.name })}
            onClick={() => onRemove(p)}
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}

const NOT_INVITED = tr("They stay only in {app}: they do not get the invite.");

/** "Novo evento": people chosen before the event exists. */
export function PendingPeople({
  people,
  onChange,
  disabled = false,
}: {
  readonly people: readonly ContactHit[];
  readonly onChange: (people: readonly ContactHit[]) => void;
  readonly disabled?: boolean;
}) {
  return (
    <section className="space-y-2" data-testid="pending-people">
      <SectionLabel as="h3">{tr("Participants")}</SectionLabel>
      <PeopleList
        people={people}
        disabled={disabled}
        onRemove={(hit) => onChange(people.filter((p) => p.id !== hit.id))}
      />
      <ContactSearch
        exclude={new Set(people.map((p) => p.id))}
        disabled={disabled}
        onPick={(hit) => onChange([...people, hit])}
      />
      <p className="text-text-muted text-xs">{NOT_INVITED}</p>
    </section>
  );
}

export interface EventPeopleProps {
  readonly event: CalendarEvent;
  readonly projects: readonly ProjectOption[];
  /** For tests: the instant "now" means. */
  readonly now?: Date;
}

/** "Editar evento": the participants, live, and "Como correu?" once the event is over. */
export function EventPeople({ event, projects, now }: EventPeopleProps) {
  const [people, setPeople] = useState<readonly ContactHit[]>([]);
  const [meetings, setMeetings] = useState<readonly EventMeeting[]>([]);
  const [load, setLoad] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [logging, setLogging] = useState(false);

  const refresh = useCallback(async () => {
    const r = await safeAction(() => listEventLinks(event.id));
    if (!r.ok) {
      setError(r.error.message);
      setLoad((l) => (l === "ready" ? l : "failed"));
      return;
    }
    setError(null);
    setPeople(r.participants);
    setMeetings(r.meetings);
    setLoad("ready");
  }, [event.id]);

  useEffect(() => {
    void (async () => {
      await refresh();
    })();
  }, [refresh]);

  const write = async (call: () => Promise<{ ok: boolean; error?: { message: string } }>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    const r = await safeAction(call);
    setBusy(false);
    if (!r.ok) setError(("error" in r && r.error?.message) || tr("Something went wrong."));
    await refresh();
  };

  const ended = event.status === "scheduled" && eventHasEnded(event, now);

  return (
    <section className="space-y-2" data-testid="event-people" aria-label={tr("Participants")}>
      <SectionLabel as="h3">{tr("Participants")}</SectionLabel>
      {load === "loading" ? <p className="text-text-muted text-sm">{tr("Loading…")}</p> : null}
      {load === "failed" ? (
        <p role="alert" className="text-terracotta text-sm">
          {error ?? tr("Could not load the participants.")}{" "}
          <button type="button" className={ROW} onClick={() => void refresh()}>
            {tr("Try again")}
          </button>
        </p>
      ) : null}
      {load === "ready" ? (
        <>
          <PeopleList
            people={people}
            disabled={busy}
            onRemove={(hit) => void write(() => removeEventParticipant(event.id, hit.id))}
          />
          {event.status === "scheduled" ? (
            <ContactSearch
              exclude={new Set(people.map((p) => p.id))}
              disabled={busy}
              onPick={(hit) => void write(() => addEventParticipants(event.id, [hit.id]))}
            />
          ) : null}
          <p className="text-text-muted text-xs">{NOT_INVITED}</p>
          {error !== null ? (
            <p role="alert" className="text-terracotta text-sm">
              {error}
            </p>
          ) : null}
        </>
      ) : null}

      {meetings.length > 0 ? (
        <ul className="space-y-1" aria-label={tr("Logged")}>
          {meetings.map((m) => (
            <li key={m.id} className="text-sm" data-testid="event-meeting">
              <span className="text-teal">{tr("Logged")}</span>
              <span className="text-text-muted"> · {formatDateTimeShort(m.occurred_at)}</span>
              {m.summary_md ? (
                <span className="text-text"> · {m.summary_md.slice(0, 140)}</span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {notice !== null ? (
        <p role="status" className="text-teal text-sm">
          {notice}
        </p>
      ) : null}

      {ended && load === "ready" && meetings.length === 0 && !logging ? (
        <button type="button" className={BUTTON_PRIMARY} onClick={() => setLogging(true)}>
          {tr("How did it go?")}
        </button>
      ) : null}
      {logging ? (
        <LogInteractionForm
          projectId={event.project_id}
          projects={projects}
          people={people.map((p) => ({ contact_id: p.id, name: p.name, archived: false }))}
          calendarEventId={event.id}
          initial={{
            kind: "meeting",
            occurredAt: event.starts_at,
            durationMin: eventDurationMin(event),
            subject: event.title.slice(0, 200),
            contactIds: people.map((p) => p.id),
          }}
          noPeopleText={tr("No participants: add them above to link them to the meeting.")}
          onCancel={() => setLogging(false)}
          onSaved={(warning) => {
            setLogging(false);
            setNotice(warning ?? tr("Meeting logged."));
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}
