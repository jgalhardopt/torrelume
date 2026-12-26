"use client";

/**
 * The Atlas composer: Enter sends, Shift+Enter is a new line, 8000 characters at
 * most (docs/02 §10). While a turn runs, Send becomes Stop. The microphone is the notes'
 * `DictationButton` (interim words straight into the field, never sends by itself), and is
 * simply absent on a browser without speech.
 */
import { tr } from "@/i18n/atlas";
import { useRef, useState, type KeyboardEvent } from "react";

import { DictationButton } from "@/components/notes/DictationButton";
import { BUTTON_PRIMARY, cx, FIELD } from "@/components/ui";
import { MESSAGE_MAX } from "@/lib/atlas/chat-contract";
import { formatNumber } from "@/lib/format";

const STOP_BUTTON = cx(
  "control inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-control border px-3 text-sm transition-colors",
  "border-orange/60 bg-orange/10 text-orange hover:bg-orange/20",
  "outline-none focus-visible:ring-2 focus-visible:ring-orange focus-visible:ring-offset-2 focus-visible:ring-offset-bg",
);

/** The counter appears near the limit, not before. */
const COUNTER_FROM = MESSAGE_MAX - 1000;

export interface ComposerProps {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly onSend: () => void;
  readonly onStop: () => void;
  /** A turn is running: Send is Stop and the field stays editable for the next message. */
  readonly streaming: boolean;
  /** Nothing can be sent (Atlas offline, mal configurado). */
  readonly disabled?: boolean;
  /** Typing is fine but sending waits (a conversation's history is still loading). */
  readonly holdSend?: boolean;
}

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  streaming,
  disabled = false,
  holdSend = false,
}: ComposerProps) {
  const [dictating, setDictating] = useState(false);
  const baseRef = useRef("");
  const length = value.length;
  const tooLong = length > MESSAGE_MAX;
  // Not while dictating: the recogniser would keep writing into the field after it was cleared.
  const canSend =
    !streaming && !disabled && !holdSend && !dictating && !tooLong && value.trim() !== "";

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (canSend) onSend();
  };

  return (
    <form
      className="border-border bg-bg flex flex-col gap-2 border-t px-3 pt-3 pb-3 sm:px-4 sm:pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend) onSend();
      }}
      aria-label={tr("Write to Atlas")}
    >
      <label htmlFor="atlas-composer" className="sr-only">
        {tr("Message to Atlas")}
      </label>
      <textarea
        id="atlas-composer"
        data-testid="atlas-composer"
        rows={2}
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={
          disabled
            ? tr("Atlas is not available.")
            : tr("Write to Atlas… (Enter sends, Shift+Enter adds a line)")
        }
        aria-invalid={tooLong}
        aria-describedby={length >= COUNTER_FROM ? "atlas-composer-count" : undefined}
        className={cx(FIELD, "max-h-48 min-h-[3.5rem] resize-none leading-relaxed")}
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {length >= COUNTER_FROM ? (
          <p
            id="atlas-composer-count"
            className={cx(
              "mr-auto text-xs tabular-nums",
              tooLong ? "text-terracotta" : "text-text-muted",
            )}
          >
            {formatNumber(length)} / {formatNumber(MESSAGE_MAX)}
            {tooLong ? tr(" · too long") : null}
          </p>
        ) : null}

        <DictationButton
          label={tr("Dictate message")}
          hideWhenUnsupported
          disabled={disabled}
          onStart={() => {
            baseRef.current = value.length === 0 || /\s$/.test(value) ? value : `${value} `;
            setDictating(true);
          }}
          onEnd={() => setDictating(false)}
          onChunk={(chunk) => onChange(`${baseRef.current}${chunk.final}${chunk.interim}`)}
        />

        {streaming ? (
          <button type="button" data-testid="atlas-stop" className={STOP_BUTTON} onClick={onStop}>
            <span aria-hidden="true">■</span>
            {tr("Stop")}
          </button>
        ) : (
          <button
            type="submit"
            data-testid="atlas-send"
            className={BUTTON_PRIMARY}
            disabled={!canSend}
          >
            {tr("Send")}
          </button>
        )}
      </div>
    </form>
  );
}
