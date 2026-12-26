"use client";

/**
 * Atlas asks before running something (Hermes `approval.request`; the run is paused).
 * Terracotta: it waits on the owner (docs/03, HITL). The command and its description are shown as plain
 * pre-wrapped text, never as markdown. The web offers only "Permitir uma vez" and "Recusar"
 * (ADR-0025): "this session" and "always" stay on Telegram. A command that is not shown whole and
 * as it is (`withheld`) can only be denied here, and the card says why.
 */
import { tr } from "@/i18n/atlas";
import { BUTTON, cx, FOCUS_RING } from "@/components/ui";
import type { ApprovalChoice, WithheldReason } from "@/lib/atlas/chat-contract";

export interface ApprovalCardProps {
  readonly command: string;
  readonly description: string;
  readonly choices: readonly ApprovalChoice[];
  readonly withheld?: WithheldReason;
  readonly busy: boolean;
  readonly error: string | null;
  readonly onChoose: (choice: ApprovalChoice) => void;
}

const WITHHELD_TEXT: Readonly<Record<WithheldReason, string>> = {
  missing: tr("The command came without its text, so it can only be denied here."),
  clipped: tr("The command is too long to show in full, so it can only be denied here."),
  hidden_characters: tr(
    "The command has characters that do not show on screen, so it can only be denied here.",
  ),
};

const ALLOW_BUTTON = cx(
  "control inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-control border px-3 text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50",
  "border-terracotta/60 bg-terracotta/10 text-terracotta hover:bg-terracotta/20",
  FOCUS_RING,
);

export function ApprovalCard({
  command,
  description,
  choices,
  withheld,
  busy,
  error,
  onChoose,
}: ApprovalCardProps) {
  return (
    <section
      data-testid="atlas-approval"
      aria-label={tr("Atlas approval request")}
      className="border-terracotta/50 bg-terracotta/5 space-y-3 rounded-[var(--radius-panel)] border p-3"
    >
      <p className="text-terracotta text-sm font-semibold">
        {tr("Atlas is asking for permission")}
      </p>
      {description === "" ? null : (
        <p className="text-text text-sm leading-relaxed break-words whitespace-pre-wrap">
          {description}
        </p>
      )}
      {command === "" ? null : (
        <pre
          data-testid="atlas-approval-command"
          className="border-border text-text max-h-48 overflow-auto rounded-[var(--radius-control)] border bg-black/40 p-2 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap"
        >
          {command}
        </pre>
      )}
      {withheld === undefined ? null : (
        <p data-testid="atlas-approval-withheld" className="text-terracotta text-xs">
          {WITHHELD_TEXT[withheld]}
        </p>
      )}
      {error === null ? null : (
        <p role="alert" className="text-terracotta text-xs">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {choices.includes("deny") ? (
          <button type="button" className={BUTTON} disabled={busy} onClick={() => onChoose("deny")}>
            {tr("Deny")}
          </button>
        ) : null}
        {choices.includes("once") && withheld === undefined ? (
          <button
            type="button"
            className={ALLOW_BUTTON}
            disabled={busy}
            onClick={() => onChoose("once")}
          >
            {tr("Allow once")}
          </button>
        ) : null}
      </div>
    </section>
  );
}
