"use client";

import { tr } from "@/i18n/pages";
import { useState, useTransition, type ReactNode } from "react";

import type { ShareTask } from "@/lib/contracts";
import { SHARE_NOTE_MAX } from "@/lib/contracts";
import { BUTTON, BUTTON_PRIMARY, FIELD, FIELD_LABEL, MetaGroup, cx } from "@/components/ui";

export interface GuestTaskRowProps {
  token: string;
  task: ShareTask;
  /** `share_links.can_complete` — a read-only link renders the button disabled. */
  canComplete: boolean;
  /** Pre-formatted on the server so the timezone cannot cause a hydration mismatch. */
  deadlineLabel: string | null;
  overdue: boolean;
  priorityLabel: string;
  /** The task description, already rendered to elements by the server. */
  children?: ReactNode;
}

type Feedback = { kind: "error" | "ok"; message: string } | null;

const PRIORITY_DOT: Record<ShareTask["priority"], string> = {
  urgent: "bg-terracotta",
  high: "bg-orange",
  medium: "bg-teal",
  low: "bg-teal-dim",
};

/**
 * One guest row (docs/03 §4 adapted for the guest surface).
 *
 * The page renders the whole list server-side, so viewing works with JavaScript
 * off; this component only adds the two writes. "Complete" flips optimistically
 * and rolls back if the POST fails. Nothing internal is shown: no assignee, no
 * HITL badge, no agent name, no project id.
 *
 * Touch targets are `min-h-11` (44 px), the size Apple and Android both ask for.
 */
export function GuestTaskRow({
  token,
  task,
  canComplete,
  deadlineLabel,
  overdue,
  priorityLabel,
  children,
}: GuestTaskRowProps) {
  const [status, setStatus] = useState<ShareTask["status"]>(task.status);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState("");
  const [feedback, setFeedback] = useState<Feedback>(null);
  const [pending, startTransition] = useTransition();

  const done = status === "done";
  // Finished work is never "overdue": the deadline stays as a plain date.
  const late = overdue && !done && status !== "cancelled";

  function post(path: string, body: unknown): Promise<Response> {
    return fetch(`/api/share/${encodeURIComponent(token)}/tasks/${task.id}/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      referrerPolicy: "no-referrer",
      body: JSON.stringify(body),
    });
  }

  function toggle() {
    if (!canComplete || pending) return;
    const next = !done;
    const previous = status;
    setStatus(next ? "done" : "todo");
    setFeedback(null);

    startTransition(async () => {
      try {
        const response = await post("complete", { done: next });
        if (response.status === 403) {
          setStatus(previous);
          setFeedback({
            kind: "error",
            message: next
              ? tr("This task cannot be completed here.")
              : tr("Only whoever manages the project can reopen this task."),
          });
          return;
        }
        if (!response.ok) throw new Error(String(response.status));
        const payload: unknown = await response.json();
        const confirmed =
          typeof payload === "object" && payload !== null && "status" in payload
            ? (payload as { status: ShareTask["status"] }).status
            : next
              ? "done"
              : "todo";
        setStatus(confirmed);
      } catch {
        setStatus(previous);
        setFeedback({ kind: "error", message: tr("Could not save. Try again.") });
      }
    });
  }

  function submitNote() {
    const trimmed = note.trim();
    if (trimmed.length === 0 || pending) return;
    setFeedback(null);

    startTransition(async () => {
      try {
        const response = await post("note", { note: trimmed });
        if (!response.ok) throw new Error(String(response.status));
        setNote("");
        setNoteOpen(false);
        setFeedback({ kind: "ok", message: tr("Note sent.") });
      } catch {
        setFeedback({ kind: "error", message: tr("Could not send the note.") });
      }
    });
  }

  return (
    <li
      data-testid="guest-task"
      data-status={status}
      className="border-border rounded-panel border bg-surface p-4"
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={`mt-2 h-2.5 w-2.5 shrink-0 rounded-full ${PRIORITY_DOT[task.priority]}`}
        />
        <div className="min-w-0 flex-1">
          {/* A title wraps, even one long unbroken string (as `TaskItem`'s does). */}
          <h2
            className={cx(
              "text-text text-base leading-snug font-semibold wrap-anywhere",
              done && "line-through opacity-60",
            )}
          >
            {task.title}
          </h2>
          <MetaGroup as="p" className="mt-1">
            <span>{tr("Priority: {priorityLabel}", { priorityLabel })}</span>
            {deadlineLabel !== null && (
              <span className={late ? "text-terracotta font-medium" : undefined}>
                {late ? tr("Overdue since") : tr("Deadline")} {deadlineLabel}
              </span>
            )}
          </MetaGroup>
          {children}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={toggle}
          disabled={!canComplete || pending}
          aria-pressed={done}
          data-testid="guest-complete"
          className={cx(done ? `${BUTTON_PRIMARY} bg-teal/25` : BUTTON, "flex-1")}
        >
          {done ? tr("Done", undefined, "state") : tr("Complete")}
        </button>

        {canComplete && (
          <button
            type="button"
            onClick={() => setNoteOpen((open) => !open)}
            aria-expanded={noteOpen}
            className={BUTTON}
          >
            {noteOpen ? tr("Cancel note") : tr("Add note")}
          </button>
        )}
      </div>

      {noteOpen && (
        <div className="mt-3">
          <label className={FIELD_LABEL} htmlFor={`note-${task.id}`}>
            {tr("Note to the person in charge")}
          </label>
          <textarea
            id={`note-${task.id}`}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            maxLength={SHARE_NOTE_MAX}
            rows={3}
            className={FIELD}
          />
          <button
            type="button"
            onClick={submitNote}
            disabled={pending || note.trim().length === 0}
            className={cx(BUTTON_PRIMARY, "mt-2 w-full")}
          >
            {tr("Send note")}
          </button>
        </div>
      )}

      {feedback !== null && (
        <p
          role="status"
          className={`mt-2 text-sm ${feedback.kind === "error" ? "text-terracotta" : "text-teal"}`}
        >
          {feedback.message}
        </p>
      )}
    </li>
  );
}
