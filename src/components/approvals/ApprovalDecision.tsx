"use client";

/**
 * The controls that decide one approval request, the same on every surface that shows one: the
 * approvals page, the task panel and the triage drawer.
 *
 * With the plain approve/reject pair they are Approve, Reject and Reply. With options of the agent's
 * own (`approvalChoices`) each option is a button that answers with that option, and there is no
 * bare Approve: it would resume the agent without telling it which one.
 */
import { tr } from "@/i18n/work";
import { useState, useTransition } from "react";

import { decideTaskApproval, type ApprovalRequest, type DecidedValue } from "@/actions/approvals";
import { useToast } from "@/components/shell/Toaster";
import { markNavCountsStale } from "@/components/shell/useNavCounts";
import { BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, cx, FIELD } from "@/components/ui";
import { safeAction } from "@/lib/safe-action";
import { approvalChoices, choiceAnswer } from "./options";

export interface ApprovalDecisionProps {
  readonly approval: ApprovalRequest;
  readonly onDecided: (id: string) => void;
}

export function ApprovalDecision({ approval, onDecided }: ApprovalDecisionProps) {
  const toast = useToast();
  const [note, setNote] = useState("");
  /** The pressed button: a decision, or `option:<text>` for one of the agent's options. */
  const [busy, setBusy] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const choices = approvalChoices(approval.options);

  function send(button: string, decision: DecidedValue, answer: string): void {
    if (decision === "answered" && answer === "") {
      toast.error(tr("Write the answer."));
      return;
    }
    setBusy(button);
    startTransition(async () => {
      const result = await safeAction(() =>
        decideTaskApproval({
          approvalId: approval.id,
          decision,
          // The text travels with every decision: an approval with details typed must not drop them.
          answer_md: answer || undefined,
        }),
      );
      setBusy(null);
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      toast.success(tr("Decision recorded."));
      // The bar's count reads again now, not only when Realtime says so.
      markNavCountsStale();
      onDecided(approval.id);
    });
  }

  const typed = note.trim();
  const disabled = busy !== null;

  return (
    <div className="space-y-3">
      {choices === null ? null : (
        <div
          role="group"
          aria-label={tr("Options for “{question}”", { question: approval.question })}
          className="flex flex-wrap gap-2"
          data-testid="approval-options"
        >
          {choices.map(({ option, label, decision }) => {
            const button = `option:${option}`;
            return (
              <button
                key={option}
                type="button"
                // An option is up to 60 characters: on a phone it wraps instead of overflowing.
                className={cx(
                  BUTTON_PRIMARY,
                  "h-auto max-w-full py-1.5 text-left whitespace-normal",
                )}
                disabled={disabled}
                aria-busy={busy === button}
                onClick={() =>
                  send(
                    button,
                    decision,
                    decision === "answered" ? choiceAnswer(option, note) : typed,
                  )
                }
              >
                {label}
              </button>
            );
          })}
        </div>
      )}

      <label className="block">
        {/* The question in the name: every card would otherwise offer the same "Answer". */}
        <span className="sr-only">
          {tr("Answer to “{question}”", { question: approval.question })}
        </span>
        <textarea
          className={`${FIELD} min-h-20 resize-y`}
          value={note}
          maxLength={19_000}
          placeholder={
            choices === null
              ? tr("Answer (to reply with text)…")
              : tr("Add a note to your choice, or write another answer…")
          }
          onChange={(event) => setNote(event.target.value)}
        />
      </label>

      <div className="flex flex-wrap gap-2">
        {choices === null ? (
          <button
            type="button"
            className={BUTTON_PRIMARY}
            disabled={disabled}
            aria-busy={busy === "approved"}
            onClick={() => send("approved", "approved", typed)}
          >
            {busy === "approved" ? tr("Approving…") : tr("Approve")}
          </button>
        ) : null}
        <button
          type="button"
          className={BUTTON_DANGER}
          disabled={disabled}
          aria-busy={busy === "rejected"}
          onClick={() => send("rejected", "rejected", typed)}
        >
          {busy === "rejected" ? tr("Rejecting…") : tr("Reject")}
        </button>
        <button
          type="button"
          className={BUTTON}
          disabled={disabled}
          aria-busy={busy === "answered"}
          onClick={() => send("answered", "answered", typed)}
        >
          {busy === "answered" ? tr("Replying…") : tr("Reply")}
        </button>
      </div>
    </div>
  );
}
