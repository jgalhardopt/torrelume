"use client";

/**
 * ADR-0027 — "Registar chamada": log a call, meeting, message or visit against a
 * project, phone first.
 *
 * One tap per choice: the kind, the direction, the call's outcome are chips, not selects. The
 * project's people come ticked when there is only one. The summary can be dictated (the notes'
 * `DictationButton`; `source = 'voice'` then). The next step can become a task of the project, due
 * at 18:00 on the chosen day (`logInteraction`).
 *
 * On a person's page the project is a choice among theirs (or none), and the person is
 * ticked; a follow-up task needs a project, so its box hides without one.
 *
 * Fields a kind does not have are hidden and not sent (a meeting has no direction, only a call
 * has an outcome), mirroring the table checks of migration 103.
 *
 * Also the agenda's "Como correu?": `initial` prefills the kind, time, duration, subject
 * and people (the event's participants) and `calendarEventId` links the meeting to the event. The
 * project choice is then every project, so past a handful it is a select instead of chips.
 */
import { timeZone } from "@/i18n/config";
import { tr } from "@/i18n/crm";
import { useId, useRef, useState } from "react";

import { logInteraction, type ProjectPerson } from "@/actions/crm";
import { ProjectPicker } from "@/components/crm/ProjectPicker";
import { DictationButton } from "@/components/notes/DictationButton";
import { BUTTON, BUTTON_PRIMARY, Chip, cx, FIELD, FIELD_LABEL } from "@/components/ui";
import { localDate, localTime, zonedDateTime } from "@/lib/calendar/time";
import {
  CALL_OUTCOMES,
  DIRECTION_LABEL,
  DIRECTIONS,
  KIND_LABEL,
  kindHasDirection,
  kindHasDuration,
  LOGGABLE_KINDS,
  OUTCOME_LABEL,
  type CallOutcome,
  type Direction,
  type LoggableKind,
} from "@/lib/crm/labels";

/** Who can be ticked: a project's people, or (on a person's page) that person alone. */
export type LoggablePerson = Pick<ProjectPerson, "contact_id" | "name" | "archived">;

/** What the form starts with ("Como correu?" fills it from the event). */
export interface LogInteractionInitial {
  readonly kind?: LoggableKind;
  /** ISO instant. */
  readonly occurredAt?: string;
  readonly durationMin?: number | null;
  readonly subject?: string;
  readonly contactIds?: readonly string[];
}

/** More projects than this are offered as a select, not chips. */
const PROJECT_CHIPS_MAX = 6;

export interface LogInteractionFormProps {
  /**
   * The project the conversation belongs to. Null on a person's page, where
   * `projects` (theirs) are offered as chips and "Sem projeto" is allowed.
   */
  readonly projectId: string | null;
  readonly people: readonly LoggablePerson[];
  /** The projects to choose from; without it the form is for `projectId` only. */
  readonly projects?: readonly { readonly id: string; readonly name: string }[];
  readonly initial?: LogInteractionInitial;
  /** The agenda event this meeting was ("Como correu?"). */
  readonly calendarEventId?: string;
  /** The line shown when there is nobody to tick. */
  readonly noPeopleText?: string;
  /** Called after a successful save, with a warning when the follow-up task failed. */
  readonly onSaved: (warning?: string) => void;
  readonly onCancel: () => void;
  /** For tests: the instant "agora" means. */
  readonly now?: Date;
}

export function LogInteractionForm({
  projectId: fixedProject,
  people,
  projects,
  initial,
  calendarEventId,
  noPeopleText = tr(
    "This project has no people yet. Add them under People to link them to conversations.",
  ),
  onSaved,
  onCancel,
  now,
}: LogInteractionFormProps) {
  const id = useId();
  const start =
    initial?.occurredAt !== undefined ? new Date(initial.occurredAt) : (now ?? new Date());
  // One project of theirs is the likely one; with several the owner picks (or none).
  const [projectId, setProjectId] = useState<string | null>(() =>
    projects === undefined
      ? fixedProject
      : (fixedProject ?? (projects.length === 1 ? (projects[0]?.id ?? null) : null)),
  );
  const [kind, setKind] = useState<LoggableKind>(initial?.kind ?? "call");
  const [direction, setDirection] = useState<Direction>("out");
  const [outcome, setOutcome] = useState<CallOutcome | null>("connected");
  const [date, setDate] = useState(() => localDate(start, timeZone()));
  const [time, setTime] = useState(() => localTime(start, timeZone()));
  const [duration, setDuration] = useState(() =>
    initial?.durationMin === undefined || initial.durationMin === null
      ? ""
      : String(initial.durationMin),
  );
  const [who, setWho] = useState<ReadonlySet<string>>(() =>
    initial?.contactIds !== undefined
      ? new Set(initial.contactIds)
      : people.length === 1 && people[0] !== undefined
        ? new Set([people[0].contact_id])
        : new Set(),
  );
  const [subject, setSubject] = useState(initial?.subject ?? "");
  const [summary, setSummary] = useState("");
  const [nextStep, setNextStep] = useState("");
  const [due, setDue] = useState("");
  const [followUp, setFollowUp] = useState(false);
  const [dictated, setDictated] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const baseRef = useRef("");

  const directionLabels = kind === "message" ? DIRECTION_LABEL.message : DIRECTION_LABEL.call;
  const activePeople = people.filter((person) => !person.archived);

  const toggle = (contactId: string) =>
    setWho((current) => {
      const next = new Set(current);
      if (next.has(contactId)) next.delete(contactId);
      else next.add(contactId);
      return next;
    });

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    const minutes = duration.trim() === "" ? undefined : Number(duration);
    if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440)) {
      setError(tr("Duration is in minutes, from 0 to 1440."));
      return;
    }
    let occurredAt: string;
    try {
      occurredAt = zonedDateTime(date, time, timeZone()).toISOString();
    } catch {
      setError(tr("Invalid date or time."));
      return;
    }
    setBusy(true);
    try {
      const result = await logInteraction({
        kind,
        ...(kindHasDirection(kind) ? { direction } : {}),
        ...(kind === "call" && outcome !== null ? { outcome } : {}),
        ...(kindHasDuration(kind) && minutes !== undefined ? { duration_min: minutes } : {}),
        occurred_at: occurredAt,
        subject,
        summary_md: summary,
        next_step: nextStep,
        next_step_due: due,
        project_id: projectId,
        ...(calendarEventId === undefined ? {} : { calendar_event_id: calendarEventId }),
        contact_ids: [...who],
        source: dictated ? "voice" : "text",
        create_follow_up: followUp && projectId !== null,
      });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      onSaved(result.warning);
    } catch {
      setError(tr("Connection failed. Try again."));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      data-testid="log-interaction-form"
      aria-label={tr("Log conversation")}
      className="space-y-4 rounded-control border border-border p-3"
      onSubmit={(event) => void submit(event)}
    >
      <fieldset className="space-y-2">
        <legend className={FIELD_LABEL}>{tr("Type", undefined, "what")}</legend>
        <div className="flex flex-wrap gap-2">
          {LOGGABLE_KINDS.map((option) => (
            <Chip key={option} selected={kind === option} onClick={() => setKind(option)}>
              {KIND_LABEL[option]}
            </Chip>
          ))}
        </div>
      </fieldset>

      {projects !== undefined && projects.length > PROJECT_CHIPS_MAX ? (
        <ProjectPicker
          label={tr("Project")}
          projects={projects}
          value={projectId ?? ""}
          onChange={(value) => setProjectId(value === "" ? null : value)}
          noneLabel={tr("No project")}
          disabled={busy}
        />
      ) : projects !== undefined && projects.length > 0 ? (
        <fieldset className="space-y-2">
          <legend className={FIELD_LABEL}>{tr("Project")}</legend>
          <div className="flex flex-wrap gap-2">
            {projects.map((project) => (
              <Chip
                key={project.id}
                selected={projectId === project.id}
                onClick={() => setProjectId(project.id)}
              >
                {project.name}
              </Chip>
            ))}
            <Chip selected={projectId === null} onClick={() => setProjectId(null)}>
              {tr("No project")}
            </Chip>
          </div>
        </fieldset>
      ) : null}

      {kindHasDirection(kind) ? (
        <fieldset className="space-y-2">
          <legend className={FIELD_LABEL}>{tr("Direction")}</legend>
          <div className="flex flex-wrap gap-2">
            {DIRECTIONS.map((option) => (
              <Chip
                key={option}
                selected={direction === option}
                onClick={() => setDirection(option)}
              >
                {directionLabels[option]}
              </Chip>
            ))}
          </div>
        </fieldset>
      ) : null}

      {kind === "call" ? (
        <fieldset className="space-y-2">
          <legend className={FIELD_LABEL}>{tr("Outcome")}</legend>
          <div className="flex flex-wrap gap-2">
            {CALL_OUTCOMES.map((option) => (
              <Chip
                key={option}
                selected={outcome === option}
                onClick={() => setOutcome((current) => (current === option ? null : option))}
              >
                {OUTCOME_LABEL[option]}
              </Chip>
            ))}
          </div>
        </fieldset>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Day")}</span>
          <input
            type="date"
            required
            className={FIELD}
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Time")}</span>
          <input
            type="time"
            required
            className={FIELD}
            value={time}
            onChange={(e) => setTime(e.target.value)}
          />
        </label>
        {kindHasDuration(kind) ? (
          <label className="space-y-1">
            <span className={FIELD_LABEL}>{tr("Duration (min)")}</span>
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={1440}
              className={FIELD}
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
            />
          </label>
        ) : null}
      </div>

      {activePeople.length > 0 ? (
        <fieldset className="space-y-2">
          <legend className={FIELD_LABEL}>{tr("With whom")}</legend>
          <div className="flex flex-wrap gap-2">
            {activePeople.map((person) => (
              <Chip
                key={person.contact_id}
                selected={who.has(person.contact_id)}
                onClick={() => toggle(person.contact_id)}
              >
                {person.name}
              </Chip>
            ))}
          </div>
        </fieldset>
      ) : (
        <p className="text-text-muted text-sm">{noPeopleText}</p>
      )}

      <label className="block space-y-1">
        <span className={FIELD_LABEL}>{tr("Subject")}</span>
        <input
          className={FIELD}
          maxLength={200}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
        />
      </label>

      <div className="space-y-1">
        <label htmlFor={`${id}-summary`} className={FIELD_LABEL}>
          {tr("Summary")}
        </label>
        <textarea
          id={`${id}-summary`}
          rows={4}
          maxLength={4000}
          className={cx(FIELD, "h-auto py-2")}
          placeholder={tr("What was discussed, what was agreed.")}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
        />
        <div className="flex">
          <DictationButton
            disabled={busy}
            label={tr("Dictate summary")}
            onStart={() => {
              baseRef.current =
                summary.length === 0 || summary.endsWith(" ") ? summary : `${summary} `;
              setDictated(true);
            }}
            onChunk={(chunk) => setSummary(`${baseRef.current}${chunk.final}${chunk.interim}`)}
          />
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Next step")}</span>
          <input
            className={FIELD}
            maxLength={500}
            value={nextStep}
            onChange={(e) => setNextStep(e.target.value)}
          />
        </label>
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Due")}</span>
          <input
            type="date"
            className={FIELD}
            value={due}
            onChange={(e) => setDue(e.target.value)}
          />
        </label>
      </div>
      {/* A follow-up task lives in a project: no project, no task. */}
      {projectId === null ? null : (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={followUp}
            disabled={nextStep.trim().length === 0}
            onChange={(e) => setFollowUp(e.target.checked)}
          />
          {tr("Create a follow-up task in the project")}
        </label>
      )}

      {error === null ? null : (
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={busy}>
          {busy ? tr("Saving…") : tr("Save")}
        </button>
        <button type="button" className={BUTTON} onClick={onCancel} disabled={busy}>
          {tr("Cancel")}
        </button>
      </div>
    </form>
  );
}
