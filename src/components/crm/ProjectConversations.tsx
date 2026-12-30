"use client";

/**
 * ADR-0027 — "Conversas": one timeline per project, newest first. Logged
 * conversations (calls, meetings, messages, visits; emails) and the project's
 * agenda events, merged by time. Each conversation shows who, the outcome, the owner's summary,
 * Atlas's summary when there is one ("por Atlas", D5), and the next step with its date.
 *
 * "Registar" opens `LogInteractionForm`. A conversation can be corrected (summary, next step) or
 * removed; its follow-up task stays.
 *
 * A linked email shows its sender and "Abrir no Correio" (found again by its Message-ID,
 * `/correio?interacao=`); removing it only unlinks it. An agenda event whose meeting was logged
 * ("Como correu?") shows once, as the meeting.
 */
import { timeZone } from "@/i18n/config";
import { tr } from "@/i18n/crm";
import { useAccess, useViewer } from "@/components/people/viewer-context";
import { makerOf } from "@/lib/people/viewer";
import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";

import {
  deleteInteraction,
  listProjectConversations,
  updateInteraction,
  type ConversationRow,
  type ProjectEventRow,
  type ProjectPerson,
} from "@/actions/crm";
import { getCallTranscript } from "@/actions/transcript";
import {
  BUTTON,
  BUTTON_PRIMARY,
  BUTTON_QUIET,
  cx,
  EmptyState,
  ErrorState,
  FIELD,
  FIELD_LABEL,
  SectionLabel,
  Skeleton,
} from "@/components/ui";
import { DIRECTION_LABEL, KIND_LABEL, OUTCOME_LABEL } from "@/lib/crm/labels";
import { localDate } from "@/lib/calendar/time";
import { dayMonthYear } from "@/lib/calendar/view";
import { formatDateTimeShort } from "@/lib/format";
import { safeAction } from "@/lib/safe-action";

import { LogInteractionForm } from "./LogInteractionForm";
import { useInteractionsLive, type LiveSubscribe } from "./useInteractionsLive";

const ROW_ACTION = cx(BUTTON_QUIET, "control-sm");

export interface ProjectConversationsProps {
  readonly projectId: string;
  readonly people: readonly ProjectPerson[];
  /** The read; a fixture in the `/dev/components/crm` gallery. */
  readonly loadConversations?: typeof listProjectConversations;
  /** Realtime for Atlas's rows; a fake in tests. */
  readonly subscribeLive?: LiveSubscribe;
}

type Entry =
  | { readonly type: "talk"; readonly at: string; readonly row: ConversationRow }
  | { readonly type: "event"; readonly at: string; readonly row: ProjectEventRow };

/** "Chamada feita · Atendeu · 12 min" — the line under the date. */
export function conversationHeadline(row: ConversationRow): string {
  const kind = KIND_LABEL[row.kind];
  const direction =
    row.direction !== null &&
    (row.kind === "call" || row.kind === "message" || row.kind === "email")
      ? DIRECTION_LABEL[row.kind][row.direction].toLowerCase()
      : null;
  const parts = [direction === null ? kind : `${kind} ${direction}`];
  if (row.outcome !== null) parts.push(OUTCOME_LABEL[row.outcome]);
  if (row.duration_min !== null) parts.push(`${row.duration_min} min`);
  return parts.join(" · ");
}

export function ProjectConversations({
  projectId,
  people,
  loadConversations = listProjectConversations,
  subscribeLive,
}: ProjectConversationsProps) {
  const id = useId();
  const mayWrite = useAccess(projectId).clients === "write";
  const [talks, setTalks] = useState<readonly ConversationRow[]>([]);
  const [events, setEvents] = useState<readonly ProjectEventRow[]>([]);
  const [load, setLoad] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [logging, setLogging] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const result = await loadConversations(projectId);
    if (!result.ok) {
      setError(result.error.message);
      setLoad((current) => (current === "ready" ? current : "failed"));
      return;
    }
    setTalks(result.conversations);
    setEvents(result.events);
    setLoad("ready");
  }, [projectId, loadConversations]);

  useEffect(() => {
    void (async () => {
      await refresh();
    })();
  }, [refresh]);

  // A call Atlas logs from Telegram appears here ("por Atlas") without a reload.
  useInteractionsLive(projectId, () => void refresh(), subscribeLive);

  const entries = useMemo<readonly Entry[]>(() => {
    const logged = new Set(talks.map((row) => row.calendar_event_id).filter(Boolean));
    const all: Entry[] = [
      ...talks.map((row): Entry => ({ type: "talk", at: row.occurred_at, row })),
      ...events
        .filter((row) => !logged.has(row.id))
        .map((row): Entry => ({ type: "event", at: row.starts_at, row })),
    ];
    return all.sort((a, b) => b.at.localeCompare(a.at));
  }, [talks, events]);

  const remove = async (row: ConversationRow) => {
    const question =
      row.kind === "email"
        ? tr("Unlink this email from the project? The email stays in Mail.")
        : tr("Delete this record? The follow-up task, if any, stays.");
    if (!window.confirm(question)) return;
    setBusy(true);
    setError(null);
    const result = await safeAction(() => deleteInteraction(row.id));
    if (!result.ok) setError(result.error.message);
    await refresh();
    setBusy(false);
  };

  return (
    <section
      data-testid="project-conversations"
      aria-labelledby={`${id}-title`}
      className="space-y-2"
    >
      <div className="flex items-center justify-between gap-2">
        <SectionLabel as="h3" id={`${id}-title`}>
          {tr("Conversations ({count})", { count: talks.length })}
        </SectionLabel>
        {mayWrite ? (
          <button
            type="button"
            className={logging ? BUTTON_QUIET : BUTTON_PRIMARY}
            aria-expanded={logging}
            onClick={() => {
              setNotice(null);
              setLogging((open) => !open);
            }}
          >
            {logging ? tr("Cancel") : tr("Log call")}
          </button>
        ) : null}
      </div>

      {logging ? (
        <LogInteractionForm
          projectId={projectId}
          people={people}
          onCancel={() => setLogging(false)}
          onSaved={(warning) => {
            setLogging(false);
            setNotice(warning ?? tr("Logged."));
            void refresh();
          }}
        />
      ) : null}

      {notice === null ? null : (
        <p role="status" className="text-text-muted text-sm">
          {notice}
        </p>
      )}
      {error !== null && load === "ready" ? (
        <p role="alert" className="text-danger text-sm">
          {error}
        </p>
      ) : null}

      {load === "loading" ? <Skeleton lines={2} label={tr("Loading conversations")} /> : null}
      {load === "failed" ? (
        <ErrorState
          title={tr("Could not read the conversations.")}
          description={error ?? tr("Try again.")}
          action={
            <button type="button" className={BUTTON} onClick={() => void refresh()}>
              {tr("Try again")}
            </button>
          }
        />
      ) : null}
      {load === "ready" && entries.length === 0 && !logging ? (
        <EmptyState
          title={tr("No conversations yet.")}
          description={mayWrite ? tr("Log a call, meeting or visit.") : undefined}
        />
      ) : null}

      <ol className="divide-border divide-y">
        {entries.map((entry) =>
          entry.type === "event" ? (
            <li
              key={`e-${entry.row.id}`}
              data-testid="conversation-event"
              className="space-y-0.5 py-2"
            >
              <p className="text-text-muted text-xs">
                {entry.row.all_day
                  ? dayMonthYear(
                      localDate(new Date(entry.row.starts_at), entry.row.timezone ?? timeZone()),
                    )
                  : formatDateTimeShort(entry.row.starts_at)}{" "}
                {tr("· Calendar")}
              </p>
              <p className="text-text text-sm">{entry.row.title}</p>
              {entry.row.location ? (
                <p className="text-text-muted text-sm">{entry.row.location}</p>
              ) : null}
            </li>
          ) : (
            <ConversationItem
              key={entry.row.id}
              row={entry.row}
              busy={busy}
              editing={editing === entry.row.id}
              onStartEdit={() => setEditing(entry.row.id)}
              onCancelEdit={() => setEditing(null)}
              onSave={async (patch) => {
                setBusy(true);
                setError(null);
                const result = await safeAction(() => updateInteraction(entry.row.id, patch));
                setBusy(false);
                if (!result.ok) {
                  setError(result.error.message);
                  return;
                }
                setEditing(null);
                await refresh();
              }}
              onDelete={() => void remove(entry.row)}
            />
          ),
        )}
      </ol>
    </section>
  );
}

export interface ConversationItemProps {
  readonly row: ConversationRow;
  readonly busy: boolean;
  readonly editing: boolean;
  /** Extra words after the headline, such as the project on a person's timeline. */
  readonly context?: ReactNode;
  readonly onStartEdit: () => void;
  readonly onCancelEdit: () => void;
  readonly onSave: (patch: ConversationPatch) => Promise<void>;
  readonly onDelete: () => void;
}

export type ConversationPatch = {
  subject: string;
  summary_md: string;
  next_step: string;
  next_step_due: string | null;
};

/**
 * One conversation as both timelines show it (the project's "Conversas" and, a
 * person's page): when, what, who, the summaries and the next step, with "Corrigir" and "Apagar".
 */
export function ConversationItem({
  row,
  busy,
  editing,
  context,
  onStartEdit,
  onCancelEdit,
  onSave,
  onDelete,
}: ConversationItemProps) {
  const viewer = useViewer();
  const maker = makerOf(viewer);
  // A conversation is corrected by whoever logged it, and by the owner. Mail is the owner's.
  const mayChange = maker === null || row.created_by === maker;
  if (editing) {
    return (
      <li className="py-2">
        <EditConversation row={row} busy={busy} onCancel={onCancelEdit} onSave={onSave} />
      </li>
    );
  }
  return (
    <li data-testid="conversation-row" className="space-y-1 py-2">
      <p className="text-text-muted text-xs">
        {formatDateTimeShort(row.occurred_at)} · {conversationHeadline(row)}
        {row.people.length > 0
          ? ` · ${row.people.map((p) => p.name).join(", ")}`
          : row.kind === "email" && row.mail_from
            ? ` · ${row.mail_from}`
            : ""}
        {context ? <> · {context}</> : null}
      </p>
      {row.subject ? <p className="text-text text-sm font-medium">{row.subject}</p> : null}
      {row.summary_md ? (
        <p className="text-text text-sm whitespace-pre-line">{row.summary_md}</p>
      ) : null}
      {row.ai_summary_md ? (
        <div className="text-text-muted border-orange/60 border-l-2 pl-2 text-sm whitespace-pre-line">
          <span className="text-orange text-xs">
            {/* The owner's transcript summary is the model's words, not Atlas's. */}
            {row.created_by === "owner" ? tr("auto summary") : tr("by Atlas", undefined, "author")}
            {row.source === "transcript" ? tr(" · from the transcript") : null}
          </span>
          <br />
          {row.ai_summary_md}
        </div>
      ) : row.source === "transcript" ? (
        <p className="text-text-muted text-xs">{tr("from the transcript")}</p>
      ) : null}
      {row.has_transcript ? <KeptTranscript interactionId={row.id} /> : null}
      {row.next_step ? (
        <p className="text-sm">
          <span className="text-text-muted">{tr("Next step:")} </span>
          {row.next_step}
          {row.next_step_due ? (
            <span className="text-text-muted">
              {" "}
              {tr("· by {next_step_due}", { next_step_due: dayMonthYear(row.next_step_due) })}
            </span>
          ) : null}
          {row.follow_up_task_id ? (
            <span className="text-teal"> {tr("· task created")}</span>
          ) : null}
        </p>
      ) : null}
      <div className="flex gap-1">
        {/* A linked email opens in Correio (found again by its Message-ID). */}
        {maker === null && row.kind === "email" && row.mail_account_id ? (
          <Link className={ROW_ACTION} href={`/correio?interacao=${encodeURIComponent(row.id)}`}>
            {tr("Open in Mail")}
          </Link>
        ) : null}
        {mayChange ? (
          <>
            <button type="button" className={ROW_ACTION} disabled={busy} onClick={onStartEdit}>
              {tr("Fix")}
            </button>
            <button type="button" className={ROW_ACTION} disabled={busy} onClick={onDelete}>
              {row.kind === "email" ? tr("Unlink") : tr("Delete")}
            </button>
          </>
        ) : null}
      </div>
    </li>
  );
}

function EditConversation({
  row,
  busy,
  onSave,
  onCancel,
}: {
  readonly row: ConversationRow;
  readonly busy: boolean;
  readonly onSave: (patch: ConversationPatch) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const [subject, setSubject] = useState(row.subject ?? "");
  const [summary, setSummary] = useState(row.summary_md ?? "");
  const [nextStep, setNextStep] = useState(row.next_step ?? "");
  const [due, setDue] = useState(row.next_step_due ?? "");
  return (
    <form
      aria-label={tr("Fix conversation")}
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void onSave({
          subject,
          summary_md: summary,
          next_step: nextStep,
          next_step_due: due === "" || nextStep.trim() === "" ? null : due,
        });
      }}
    >
      <label className="block space-y-1">
        <span className={FIELD_LABEL}>{tr("Subject")}</span>
        <input
          className={FIELD}
          maxLength={200}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
        />
      </label>
      <label className="block space-y-1">
        <span className={FIELD_LABEL}>{tr("Summary")}</span>
        <textarea
          className={cx(FIELD, "h-auto py-2")}
          rows={4}
          maxLength={4000}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
        />
      </label>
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
      <div className="flex gap-2">
        <button type="submit" className={BUTTON_PRIMARY} disabled={busy}>
          {tr("Save")}
        </button>
        <button type="button" className={BUTTON} disabled={busy} onClick={onCancel}>
          {tr("Cancel")}
        </button>
      </div>
    </form>
  );
}

/**
 * A call transcript the owner kept ("Guardar a transcrição"): read only on request, so the
 * timeline never carries the text.
 */
function KeptTranscript({ interactionId }: { readonly interactionId: string }) {
  const [text, setText] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = async () => {
    if (open) {
      setOpen(false);
      return;
    }
    setError(null);
    if (text === null) {
      try {
        const result = await getCallTranscript(interactionId);
        if (!result.ok) {
          setError(result.error.message);
          return;
        }
        setText(result.text);
      } catch {
        setError(tr("Connection failed. Try again."));
        return;
      }
    }
    setOpen(true);
  };
  return (
    <div className="space-y-1">
      <button
        type="button"
        className={ROW_ACTION}
        aria-expanded={open}
        onClick={() => void toggle()}
      >
        {open ? tr("Hide transcript") : tr("View transcript")}
      </button>
      {error === null ? null : (
        <p role="alert" className="text-danger text-xs">
          {error}
        </p>
      )}
      {open && text !== null ? (
        <p
          data-testid="kept-transcript"
          className="text-text-muted border-border max-h-80 overflow-y-auto border-l-2 pl-2 text-sm whitespace-pre-line"
        >
          {text}
        </p>
      ) : null}
    </div>
  );
}
