"use client";

/**
 * "Novo evento" and "Editar evento". Título, data, horas de início e fim (or
 * "Dia inteiro", which hides the times), local, descrição, lembrete and an optional project or
 * task link. Dates and times are wall-clock values in the instance's zone (`form-model.ts` turns them into
 * instants), whatever zone the browser is in.
 *
 * The checks run on submit and then on every change, so a fixed field clears its message as soon
 * as it is right. A message the server sends back (it checks again) shows above the buttons.
 */
import { tr } from "@/i18n/calendar";
import { useId, useState, type FormEvent } from "react";

import { BUTTON, BUTTON_PRIMARY, BUTTON_QUIET, FIELD, FIELD_LABEL, cx } from "@/components/ui";
import { zoneCity } from "@/lib/calendar/time";
import { formatSpan } from "@/lib/format";

import {
  REMIND_OPTIONS,
  validateForm,
  type EventFormErrors,
  type EventFormField,
  type EventFormValues,
} from "./form-model";
import type { ProjectOption, TaskRef } from "./types";

export interface EventFormProps {
  readonly mode: "create" | "edit";
  readonly initial: EventFormValues;
  readonly projects: readonly ProjectOption[];
  readonly tasks: readonly TaskRef[];
  readonly busy?: boolean;
  /** The server's message after a refused save. */
  readonly serverError?: string | null;
  readonly onSubmit: (values: EventFormValues) => void;
  readonly onClose: () => void;
  /** False when no mail server is set for the calendar: nothing is said about an invitation. */
  readonly invites?: boolean;
  /** Why a reminder would not be sent on this server; shown once one is chosen. */
  readonly remindWarning?: string | null;
  /** Edit only: opens the cancel confirmation. */
  readonly onCancelEvent?: () => void;
}

export function EventForm({
  mode,
  initial,
  projects,
  tasks,
  busy = false,
  serverError = null,
  invites = true,
  remindWarning = null,
  onSubmit,
  onClose,
  onCancelEvent,
}: EventFormProps) {
  const ids = useId();
  const [values, setValues] = useState<EventFormValues>(initial);
  const [multiDay, setMultiDay] = useState(initial.endDate !== initial.date);
  const [checked, setChecked] = useState(false);
  const errors: EventFormErrors = checked ? validateForm(values) : {};

  function patch(next: Partial<EventFormValues>): void {
    setValues((current) => {
      const merged = { ...current, ...next };
      // One day unless "Termina noutro dia": the last day follows the first.
      if (!multiDay && next.date !== undefined) merged.endDate = next.date;
      return merged;
    });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setChecked(true);
    const found = validateForm(values);
    if (Object.keys(found).length > 0) {
      const first = Object.keys(found)[0] as EventFormField;
      document.getElementById(`${ids}-${first}`)?.focus();
      return;
    }
    onSubmit(values);
  }

  const field = (name: EventFormField) => ({
    id: `${ids}-${name}`,
    "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? `${ids}-${name}-error` : undefined,
  });
  const message = (name: EventFormField) =>
    errors[name] ? (
      <p id={`${ids}-${name}-error`} className="text-terracotta mt-1 text-xs">
        {errors[name]}
      </p>
    ) : null;

  const remindKnown = REMIND_OPTIONS.some((option) => option.value === values.remind);
  const linkedTask = values.taskId ? tasks.find((task) => task.id === values.taskId) : undefined;
  const projectKnown = values.projectId === "" || projects.some((p) => p.id === values.projectId);

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-4" data-testid="event-form">
      <h2 className="text-text text-base font-semibold">
        {mode === "create" ? tr("New event") : tr("Edit event")}
      </h2>

      <div>
        <label className={FIELD_LABEL} htmlFor={`${ids}-title`}>
          {tr("Title")}
        </label>
        <input
          {...field("title")}
          data-autofocus
          className={FIELD}
          value={values.title}
          maxLength={400}
          autoComplete="off"
          onChange={(event) => patch({ title: event.target.value })}
        />
        {message("title")}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={FIELD_LABEL} htmlFor={`${ids}-date`}>
            {multiDay ? tr("First day") : tr("Date")}
          </label>
          <input
            {...field("date")}
            type="date"
            className={FIELD}
            value={values.date}
            onChange={(event) => patch({ date: event.target.value })}
          />
          {message("date")}
        </div>
        {multiDay ? (
          <div>
            <label className={FIELD_LABEL} htmlFor={`${ids}-endDate`}>
              {values.allDay ? tr("Last day") : tr("End date")}
            </label>
            <input
              {...field("endDate")}
              type="date"
              className={FIELD}
              value={values.endDate}
              onChange={(event) => patch({ endDate: event.target.value })}
            />
            {message("endDate")}
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label className="touch-hit text-text inline-flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={values.allDay}
            onChange={(event) => patch({ allDay: event.target.checked })}
          />
          {tr("All day")}
        </label>
        <button
          type="button"
          className={BUTTON_QUIET}
          aria-pressed={multiDay}
          onClick={() => {
            if (multiDay) patch({ endDate: values.date });
            setMultiDay(!multiDay);
          }}
        >
          {multiDay ? tr("Ends the same day") : tr("Ends another day")}
        </button>
      </div>

      {values.allDay ? null : (
        <div className="grid grid-cols-2 gap-3" data-testid="event-times">
          <div>
            <label className={FIELD_LABEL} htmlFor={`${ids}-startTime`}>
              {tr("Start")}
            </label>
            <input
              {...field("startTime")}
              type="time"
              step={300}
              className={FIELD}
              value={values.startTime}
              onChange={(event) => patch({ startTime: event.target.value })}
            />
            {message("startTime")}
          </div>
          <div>
            <label className={FIELD_LABEL} htmlFor={`${ids}-endTime`}>
              {tr("End")}
            </label>
            <input
              {...field("endTime")}
              type="time"
              step={300}
              className={FIELD}
              value={values.endTime}
              onChange={(event) => patch({ endTime: event.target.value })}
            />
            {message("endTime")}
          </div>
          <p className="text-text-muted col-span-2 text-xs">
            {tr("{city} time.", { city: zoneCity() })}
          </p>
        </div>
      )}

      <div>
        <label className={FIELD_LABEL} htmlFor={`${ids}-location`}>
          {tr("Location")}
        </label>
        <input
          {...field("location")}
          className={FIELD}
          value={values.location}
          autoComplete="off"
          onChange={(event) => patch({ location: event.target.value })}
        />
        {message("location")}
      </div>

      <div>
        <label className={FIELD_LABEL} htmlFor={`${ids}-description`}>
          {tr("Description")}
        </label>
        <textarea
          {...field("description")}
          className={cx(FIELD, "min-h-20 resize-y")}
          value={values.description}
          onChange={(event) => patch({ description: event.target.value })}
        />
        {message("description")}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={FIELD_LABEL} htmlFor={`${ids}-remind`}>
            {tr("Reminder")}
          </label>
          <select
            id={`${ids}-remind`}
            className={FIELD}
            value={values.remind}
            onChange={(event) => patch({ remind: event.target.value })}
          >
            {REMIND_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
            {/* A lead time an agent chose that the list does not have: kept, never rewritten. */}
            {remindKnown ? null : (
              <option value={values.remind}>
                {tr("{value} before", { value: formatSpan(Number(values.remind) * 60_000) })}
              </option>
            )}
          </select>
          {remindWarning !== null && values.remind !== "" ? (
            <p role="status" className="text-terracotta mt-1 text-xs">
              {remindWarning}
            </p>
          ) : null}
        </div>
        <div>
          <label className={FIELD_LABEL} htmlFor={`${ids}-project`}>
            {tr("Project")}
          </label>
          <select
            id={`${ids}-project`}
            className={FIELD}
            value={values.projectId}
            onChange={(event) => patch({ projectId: event.target.value })}
          >
            <option value="">{tr("No project")}</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.name}
              </option>
            ))}
            {projectKnown ? null : (
              <option value={values.projectId}>{tr("Archived project")}</option>
            )}
          </select>
        </div>
      </div>

      {values.taskId ? (
        <div
          className="text-text flex flex-wrap items-center gap-2 text-sm"
          data-testid="event-task"
        >
          <span>
            <span className="text-text-muted">{tr("Task:")} </span>
            {linkedTask?.title ?? tr("linked task")}
          </span>
          <button type="button" className={BUTTON_QUIET} onClick={() => patch({ taskId: "" })}>
            {tr("Remove link")}
          </button>
        </div>
      ) : null}

      {invites ? (
        <p className="text-text-muted text-xs">{tr("On save, the invite is emailed to you.")}</p>
      ) : null}

      {serverError === null ? null : (
        <p role="alert" className="text-terracotta text-sm">
          {serverError}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={busy}>
          {busy ? tr("Saving…") : mode === "create" ? tr("Create event") : tr("Save")}
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={onClose}>
          {tr("Close")}
        </button>
        {mode === "edit" && onCancelEvent !== undefined ? (
          <button
            type="button"
            className={cx(BUTTON_QUIET, "ml-auto")}
            disabled={busy}
            onClick={onCancelEvent}
          >
            {tr("Cancel event")}
          </button>
        ) : null}
      </div>
    </form>
  );
}
