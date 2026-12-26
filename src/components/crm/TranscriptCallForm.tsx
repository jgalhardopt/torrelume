"use client";

/**
 * ADR-0027 A4 — "Colar transcrição" on a person's page: an iPhone call recording's
 * transcript (iOS 18.1+ saves it in Notes) becomes a logged call with its brief summary.
 *
 * Two steps. First the text: pasted, or a .txt read in the browser. "Resumir" sends it to the
 * model chosen in Definições › Modelos (the line under the box says so: it leaves the server);
 * "Escrever eu" skips the model. Then the four parts (assunto · o que se falou · decisões ·
 * próximo passo), editable, with the call's direction, day, time, length and project. A summary
 * the model wrote is saved as the AI summary; one the owner wrote, as the owner's own (D5).
 *
 * The transcript is not kept unless the owner ticks "Guardar a transcrição".
 */
import { timeZone } from "@/i18n/config";
import { tr } from "@/i18n/crm";
import { useId, useState } from "react";

import { logTranscriptCall, summariseCallTranscript } from "@/actions/transcript";
import {
  BUTTON,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  Chip,
  cx,
  FIELD,
  FIELD_LABEL,
} from "@/components/ui";
import { localDate, localTime, zonedDateTime } from "@/lib/calendar/time";
import {
  AI_ASSUNTO_MAX,
  AI_DECISOES_MAX,
  AI_FALOU_MAX,
  AI_PROXIMO_MAX,
} from "@/lib/crm/ai-summary";
import { DIRECTION_LABEL, DIRECTIONS, type Direction } from "@/lib/crm/labels";
import { TRANSCRIPT_MAX } from "@/lib/crm/schema";

/** A .txt bigger than this is not a call transcript (and would not fit the limit anyway). */
const FILE_MAX_BYTES = 512 * 1024;

export interface TranscriptCallFormProps {
  readonly contact: { readonly id: string; readonly name: string };
  readonly projects: readonly { readonly id: string; readonly name: string }[];
  readonly projectId: string | null;
  readonly onSaved: (warning?: string) => void;
  readonly onCancel: () => void;
  /** For tests: the instant "agora" means. */
  readonly now?: Date;
}

type Parts = { assunto: string; falou: string; decisoes: string; proximo: string };
const NO_PARTS: Parts = { assunto: "", falou: "", decisoes: "", proximo: "" };

export function TranscriptCallForm({
  contact,
  projects,
  projectId: startProject,
  onSaved,
  onCancel,
  now,
}: TranscriptCallFormProps) {
  const id = useId();
  const start = now ?? new Date();
  const [text, setText] = useState("");
  const [step, setStep] = useState<"text" | "summary">("text");
  const [by, setBy] = useState<"ai" | "owner">("owner");
  const [parts, setParts] = useState<Parts>(NO_PARTS);
  const [direction, setDirection] = useState<Direction>("out");
  const [date, setDate] = useState(() => localDate(start, timeZone()));
  const [time, setTime] = useState(() => localTime(start, timeZone()));
  const [duration, setDuration] = useState("");
  const [due, setDue] = useState("");
  const [projectId, setProjectId] = useState<string | null>(startProject);
  const [keep, setKeep] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const set =
    (key: keyof Parts) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setParts((current) => ({ ...current, [key]: e.target.value }));

  const readFile = async (file: File | undefined) => {
    setError(null);
    if (!file) return;
    if (file.size > FILE_MAX_BYTES) {
      setError(tr("File too large for a transcript."));
      return;
    }
    try {
      setText((await file.text()).replace(/^﻿/, "").slice(0, TRANSCRIPT_MAX));
    } catch {
      setError(tr("Could not read the file."));
    }
  };

  const summarise = async () => {
    setError(null);
    setNotice(null);
    if (text.trim().length === 0) {
      setError(tr("Paste the transcript first."));
      return;
    }
    setBusy(true);
    try {
      const result = await summariseCallTranscript({ text, person: contact.name });
      if (result.ok) {
        setParts({
          assunto: result.summary.assunto,
          falou: result.summary.o_que_se_falou,
          decisoes: result.summary.decisoes ?? "",
          proximo: result.summary.proximo_passo ?? "",
        });
        setBy("ai");
      } else {
        // No model, or it failed: the owner writes the parts; the text stays where it was.
        setBy("owner");
        setNotice("reason" in result ? result.message : result.error.message);
      }
      setStep("summary");
    } catch {
      setError(tr("Connection failed. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    const minutes = duration.trim() === "" ? undefined : Number(duration);
    if (minutes !== undefined && (!Number.isInteger(minutes) || minutes < 0 || minutes > 1440)) {
      setError(tr("Duration is in minutes, from 0 to 1440."));
      return;
    }
    if (parts.assunto.trim().length === 0 || parts.falou.trim().length === 0) {
      setError(tr("Write at least the subject and what was discussed."));
      return;
    }
    let occurredAt: string;
    try {
      occurredAt = zonedDateTime(date, time, timeZone()).toISOString();
    } catch {
      setError(tr("Invalid date or time."));
      return;
    }
    const optional = (value: string) => (value.trim().length > 0 ? value.trim() : undefined);
    setBusy(true);
    try {
      const result = await logTranscriptCall({
        direction,
        occurred_at: occurredAt,
        ...(minutes === undefined ? {} : { duration_min: minutes }),
        project_id: projectId,
        contact_ids: [contact.id],
        summary: {
          assunto: parts.assunto.trim(),
          o_que_se_falou: parts.falou.trim(),
          ...(optional(parts.decisoes) ? { decisoes: optional(parts.decisoes) } : {}),
          ...(optional(parts.proximo) ? { proximo_passo: optional(parts.proximo) } : {}),
        },
        summary_by: by,
        next_step_due: optional(parts.proximo) ? due : "",
        keep_transcript: keep,
        ...(keep ? { transcript: text } : {}),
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

  if (step === "text") {
    return (
      <div
        data-testid="transcript-form"
        className="space-y-3 rounded-control border border-border p-3"
      >
        <div className="space-y-1">
          <label htmlFor={`${id}-text`} className={FIELD_LABEL}>
            {tr("Call transcript")}
          </label>
          <textarea
            id={`${id}-text`}
            rows={8}
            maxLength={TRANSCRIPT_MAX}
            className={cx(FIELD, "h-auto py-2")}
            placeholder={tr("Paste here the transcript your iPhone saved in Notes.")}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <label className="text-text-muted inline-flex items-center gap-2 text-sm">
            {tr("or a .txt file")}
            <input
              type="file"
              accept=".txt,text/plain"
              className="text-sm"
              aria-label={tr("Choose text file")}
              onChange={(e) => void readFile(e.target.files?.[0])}
            />
          </label>
        </div>
        <p className="text-text-muted text-xs">
          {tr(
            '"Summarize" sends the text to the model chosen in Settings › Models, outside the server. By default, {app} saves only the summary; the transcript is kept only if you save it in the next step.',
          )}
        </p>
        {error === null ? null : (
          <p role="alert" className="text-danger text-sm">
            {error}
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={BUTTON_PRIMARY}
            disabled={busy}
            onClick={() => void summarise()}
          >
            {busy ? tr("Summarizing…") : tr("Summarize")}
          </button>
          <button
            type="button"
            className={BUTTON}
            disabled={busy}
            onClick={() => {
              setBy("owner");
              setNotice(null);
              setStep("summary");
            }}
          >
            {tr("Write it myself")}
          </button>
          <button type="button" className={BUTTON_QUIET} disabled={busy} onClick={onCancel}>
            {tr("Cancel")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <form
      data-testid="transcript-form"
      aria-label={tr("Log call from transcript")}
      className="space-y-4 rounded-control border border-border p-3"
      onSubmit={(event) => void save(event)}
    >
      {notice === null ? null : (
        <p role="status" className="text-terracotta text-sm">
          {notice}
        </p>
      )}
      <p className="text-text-muted text-xs">
        {by === "ai"
          ? tr(
              "Summary made by the model: review it before saving. It is kept as an automatic summary.",
            )
          : tr("Summary written by you: it is kept as your summary.")}
      </p>

      <label className="block space-y-1">
        <span className={FIELD_LABEL}>{tr("Subject")}</span>
        <input
          className={FIELD}
          maxLength={AI_ASSUNTO_MAX}
          value={parts.assunto}
          onChange={set("assunto")}
        />
      </label>
      <label className="block space-y-1">
        <span className={FIELD_LABEL}>{tr("What was discussed")}</span>
        <textarea
          rows={3}
          maxLength={AI_FALOU_MAX}
          className={cx(FIELD, "h-auto py-2")}
          value={parts.falou}
          onChange={set("falou")}
        />
      </label>
      <label className="block space-y-1">
        <span className={FIELD_LABEL}>{tr("Decisions")}</span>
        <input
          className={FIELD}
          maxLength={AI_DECISOES_MAX}
          value={parts.decisoes}
          onChange={set("decisoes")}
        />
      </label>
      <div className="grid gap-3 sm:grid-cols-[1fr_auto]">
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Next step")}</span>
          <input
            className={FIELD}
            maxLength={AI_PROXIMO_MAX}
            value={parts.proximo}
            onChange={set("proximo")}
          />
        </label>
        <label className="space-y-1">
          <span className={FIELD_LABEL}>{tr("Due")}</span>
          <input
            type="date"
            className={FIELD}
            value={due}
            disabled={parts.proximo.trim().length === 0}
            onChange={(e) => setDue(e.target.value)}
          />
        </label>
      </div>

      <fieldset className="space-y-2">
        <legend className={FIELD_LABEL}>{tr("Direction")}</legend>
        <div className="flex flex-wrap gap-2">
          {DIRECTIONS.map((option) => (
            <Chip key={option} selected={direction === option} onClick={() => setDirection(option)}>
              {DIRECTION_LABEL.call[option]}
            </Chip>
          ))}
        </div>
      </fieldset>

      {projects.length > 0 ? (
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
      </div>

      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={keep}
          disabled={text.trim().length === 0}
          onChange={(e) => setKeep(e.target.checked)}
        />
        {tr("Save the transcript (only you see it, in this conversation)")}
      </label>

      {error === null ? null : (
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={busy}>
          {busy ? tr("Saving…") : tr("Save")}
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={() => setStep("text")}>
          {tr("Back to the text")}
        </button>
        <button type="button" className={BUTTON_QUIET} disabled={busy} onClick={onCancel}>
          {tr("Cancel")}
        </button>
      </div>
    </form>
  );
}
