"use client";

/**
 * The microphone beside the note composer: a note can be spoken or
 * typed.
 *
 * The button is the whole feature: press it, talk, press it again. While it is recording it is
 * Orange and pulsing — docs/03 §2 gives Orange to "something is working" — and the words stream
 * into the textarea as they are recognised, so the correction happens in the field the user is
 * already looking at rather than in a modal.
 *
 * On a browser with no Web Speech API (Firefox today) there is no button at all, only a muted
 * line. A disabled control would be a promise the browser cannot keep, and the textarea beside
 * it already does the job.
 */
import { tr } from "@/i18n/work";
import { useEffect, useRef, useState } from "react";

import { createRecognizer, type Recognizer, type SpeechChunk } from "@/lib/speech/recognition";
import { BUTTON, cx } from "@/components/ui";

/**
 * The kit button while it records: the same 36 px control in orange (docs/03: orange is
 * work in flight), written out rather than layered over `BUTTON`, whose own colours would win.
 */
const BUTTON_RECORDING = cx(
  "control inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-control border px-3 text-sm transition-colors disabled:pointer-events-none disabled:opacity-50",
  "border-orange/60 bg-orange/10 text-orange motion-safe:animate-pulse",
  "outline-none focus-visible:ring-2 focus-visible:ring-orange focus-visible:ring-offset-2 focus-visible:ring-offset-bg",
);

export interface DictationButtonProps {
  /** Every tick of the session: cumulative settled text plus the tail being revised. */
  readonly onChunk: (chunk: SpeechChunk) => void;
  /** Fired once when a session starts, so the caller can remember what it already had. */
  readonly onStart?: () => void;
  readonly onEnd?: () => void;
  readonly disabled?: boolean;
  /** The language spoken, a BCP 47 tag; `dictationLanguage()` when absent. */
  readonly lang?: string;
  /** The accessible name while idle (The Atlas composer says "Dictate message"). */
  readonly label?: string;
  /** Render nothing at all on a browser without speech, instead of the muted line. */
  readonly hideWhenUnsupported?: boolean;
}

export function DictationButton({
  onChunk,
  onStart,
  onEnd,
  disabled = false,
  lang,
  label = tr("Dictate note"),
  hideWhenUnsupported = false,
}: DictationButtonProps) {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [recording, setRecording] = useState(false);
  /** The stop was asked for and the engine is settling its last words (at most `STOP_GRACE_MS`). */
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recognizerRef = useRef<Recognizer | null>(null);

  // Support is a browser fact, so it is decided after mount: deciding it during render would
  // make the server's HTML (never supported) disagree with the client's.
  useEffect(() => {
    const recognizer = createRecognizer({ ...(lang === undefined ? {} : { lang }), interim: true });
    recognizerRef.current = recognizer;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-shot capability probe
    setSupported(recognizer !== null);
    return () => {
      recognizer?.stop();
      recognizerRef.current = null;
    };
  }, [lang]);

  if (supported === null) return null;

  if (!supported) {
    if (hideWhenUnsupported) return null;
    return (
      <p data-testid="dictation-unsupported" className="text-text-muted text-xs">
        {tr("This browser does not support dictation.")}
      </p>
    );
  }

  function toggle(): void {
    const recognizer = recognizerRef.current;
    if (recognizer === null) return;

    if (recording) {
      // The tap is acknowledged at once (no more pulse, "Finishing…"); the recognizer ends the
      // session within STOP_GRACE_MS even if the browser never confirms the stop.
      setStopping(true);
      recognizer.stop();
      return;
    }

    setError(null);
    setRecording(true);
    onStart?.();
    recognizer.start({
      onChunk,
      onError: (message) => setError(message),
      onEnd: () => {
        setRecording(false);
        setStopping(false);
        onEnd?.();
      },
    });
  }

  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        data-testid="dictation-button"
        data-recording={recording ? "true" : "false"}
        data-stopping={stopping ? "true" : "false"}
        aria-pressed={recording}
        aria-busy={stopping}
        aria-label={stopping ? tr("Finishing dictation") : recording ? tr("Stop dictation") : label}
        title={stopping ? tr("Finishing dictation") : recording ? tr("Stop dictation") : label}
        // A running session can always be stopped: the recognizer restarts itself until it is,
        // so a button disabled mid-recording (Atlas went offline) would leave the mic on. While
        // the stop settles it is disabled, so a second tap cannot start a new session over it.
        disabled={stopping || (disabled && !recording)}
        onClick={toggle}
        className={recording && !stopping ? BUTTON_RECORDING : BUTTON}
      >
        <span aria-hidden="true">●</span>
        {stopping ? tr("Finishing…") : recording ? tr("Listening…") : tr("Dictate")}
      </button>

      {error === null ? null : (
        <p role="alert" className="text-terracotta text-xs">
          {error}
        </p>
      )}
    </div>
  );
}
