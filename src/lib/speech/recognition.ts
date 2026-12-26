"use client";

/**
 * Dictation for project notes, next to plain typing.
 *
 * A thin wrapper over the browser's `SpeechRecognition` / `webkitSpeechRecognition`, and nothing
 * else: no dependency (docs/00 pins the stack, and a cloud STT service would send a project's
 * notes to a third party), no audio buffer, no model. Chrome and Safari already ship this;
 * Firefox does not, which is why `createRecognizer` returns `null` instead of throwing — the
 * button is simply not rendered there and the textarea keeps working (`DictationButton`).
 *
 * Two things this adds over the raw API, both of which every caller would otherwise re-invent:
 *
 *  - **cumulative text.** The event carries *every* result of the session, final and interim
 *    mixed, re-delivered on each tick. The caller wants "what has been said so far", so the two
 *    are folded into `{ final, interim }` where `final` only ever grows and `interim` is the
 *    still-changing tail. The composer renders `base + final + interim`, so the words stream into
 *    the textarea and settle in place.
 *  - **a stop that means stopped.** `onend` fires for a pause as well as for `stop()`, and Chrome
 *    restarts a `continuous` session by itself; the flag below makes "the user pressed stop" the
 *    only thing that ends a session, so a breath mid-sentence does not. And a stop always ends
 *    it: if the engine does not confirm within `STOP_GRACE_MS` (iOS Safari can stay silent), it
 *    is aborted and the session ends anyway, so the button can never be stuck recording.
 *
 * The DOM lib's own Web Speech types are not relied on (they are recent and partial): the three
 * members actually used are declared here and the constructor is read off `globalThis` with one
 * cast, which is also what makes the whole module trivially mockable in a test.
 */

import { langTag, locale } from "@/i18n/config";
import { tr } from "@/i18n/crm";
export interface SpeechChunk {
  /** Everything recognised for good this session — only ever grows. */
  readonly final: string;
  /** The tail the engine is still revising; replaced on every tick, `""` when settled. */
  readonly interim: string;
}

export interface RecognizerHandlers {
  readonly onChunk?: (chunk: SpeechChunk) => void;
  /** A user-facing message in the instance's language; the caller decides whether to show it. */
  readonly onError?: (message: string) => void;
  /** Fired once, when the session is really over (never for a pause). */
  readonly onEnd?: () => void;
}

export interface Recognizer {
  /** Starts a session. Calling it twice is a no-op, as is starting after `stop()`. */
  start(handlers: RecognizerHandlers): void;
  stop(): void;
}

export interface CreateRecognizerOptions {
  /** BCP-47; `dictationLanguage()` when absent. */
  readonly lang?: string;
  /** Stream the unsettled tail as it is revised. `false` only emits settled text. */
  readonly interim?: boolean;
}

/* -------------------------------------------------------------------------- */
/* Minimal shape of the browser API                                           */
/* -------------------------------------------------------------------------- */

interface SpeechAlternativeLike {
  readonly transcript: string;
}

interface SpeechResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechAlternativeLike | undefined;
}

interface SpeechResultListLike {
  readonly length: number;
  readonly [index: number]: SpeechResultLike | undefined;
}

interface SpeechResultEventLike {
  readonly results: SpeechResultListLike;
}

interface SpeechErrorEventLike {
  readonly error?: string;
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives?: number;
  onresult: ((event: SpeechResultEventLike) => void) | null;
  onerror: ((event: SpeechErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort?: () => void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

/** The four failures a user can actually do something about. */
const ERROR_MESSAGE: Record<string, string> = {
  "not-allowed": tr("Microphone access denied."),
  "service-not-allowed": tr("Microphone access denied."),
  "audio-capture": tr("No microphone available."),
  network: tr("No network for speech recognition."),
  "no-speech": tr("I heard nothing."),
};

/**
 * The constructor, or `null` where the API does not exist. Reading it through `globalThis` (and
 * not `window`) keeps the module importable during a server render, where it is simply absent.
 */
export function speechRecognitionCtor(): SpeechRecognitionCtor | null {
  const scope = globalThis as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

/** `true` when this browser can dictate. Safe to call on the server (always `false` there). */
export function isDictationSupported(): boolean {
  return speechRecognitionCtor() !== null;
}

/**
 * How long a stopped session may take to report its end before it is ended by force. Chrome
 * answers `stop()` with `onend` in well under a second (after delivering the last settled words);
 * Safari on iOS has been seen to answer with nothing at all, which left the button recording with
 * every further tap a no-op. Past this, the engine is aborted and the session ends regardless.
 */
export const STOP_GRACE_MS = 1200;

/**
 * Errors after which restarting would only fail again (and, on a phone, loop): the session ends
 * at the next `onend` instead of restarting.
 */
const FATAL_ERRORS = new Set([
  "not-allowed",
  "service-not-allowed",
  "audio-capture",
  "language-not-supported",
]);

/**
 * What people speak on this install: its language, or, on an English one (the fallback for every
 * language the app is not translated to), the browser's own.
 */
export function dictationLanguage(): string {
  if (locale() !== "en") return langTag();
  return (typeof navigator === "undefined" ? "" : navigator.language) || "en-US";
}

/**
 * A recognizer, or `null` when the browser has no Web Speech API — the caller renders the muted
 * "ditado não suportado neste browser" note instead of a dead button.
 */
export function createRecognizer(options: CreateRecognizerOptions = {}): Recognizer | null {
  const Ctor = speechRecognitionCtor();
  if (Ctor === null) return null;

  const makeEngine = (): SpeechRecognitionLike => {
    const created = new Ctor();
    created.lang = options.lang ?? dictationLanguage();
    created.continuous = true;
    created.interimResults = options.interim ?? true;
    return created;
  };

  let engine = makeEngine();
  /** Set when a session had to be ended by force: that engine may still be live, so the next
   * session gets a fresh one rather than a `start()` that throws "already started". */
  let engineSpent = false;

  let running = false;
  let stopping = false;
  let watchdog: ReturnType<typeof setTimeout> | null = null;
  let finish: (() => void) | null = null;
  /**
   * Settled text from sessions that have already ended. The engine ends on a pause and
   * is restarted below, and a new session's `results` list starts empty, so without this the
   * `final` half of every chunk would reset on a breath and the composer would overwrite what was
   * already dictated. `committed` carries the earlier sessions forward; `sessionFinal` is the
   * current session's settled text, re-delivered on each tick.
   */
  let committed = "";
  let sessionFinal = "";

  return {
    start(handlers: RecognizerHandlers): void {
      if (running) return;
      if (engineSpent) {
        engine = makeEngine();
        engineSpent = false;
      }
      const current = engine;
      running = true;
      stopping = false;
      committed = "";
      sessionFinal = "";

      /** Ends this session exactly once, whichever of `onend`, the watchdog or a failed start
       * gets there first; anything the engine says afterwards is ignored. */
      const end = (): void => {
        if (finish !== end) return;
        finish = null;
        if (watchdog !== null) clearTimeout(watchdog);
        watchdog = null;
        running = false;
        current.onresult = null;
        current.onerror = null;
        current.onend = null;
        handlers.onEnd?.();
      };
      finish = end;

      current.onresult = (event: SpeechResultEventLike): void => {
        let final = "";
        let interim = "";

        for (let index = 0; index < event.results.length; index += 1) {
          const result = event.results[index];
          const text = result?.[0]?.transcript ?? "";
          if (text.length === 0) continue;
          if (result?.isFinal === true) final += text;
          else interim += text;
        }

        sessionFinal = final;
        handlers.onChunk?.({ final: committed + final, interim });
      };

      current.onerror = (event: SpeechErrorEventLike): void => {
        const code = event.error ?? "unknown";
        // A dead microphone will not come back on its own: end at the next `onend` instead of
        // restarting into the same error.
        if (FATAL_ERRORS.has(code)) stopping = true;
        // `no-speech` and `aborted` are how a normal session ends in Chrome, not failures a
        // user needs to read about; everything else gets a message.
        if (code === "aborted") return;
        handlers.onError?.(ERROR_MESSAGE[code] ?? tr("Dictation failed."));
      };

      current.onend = (): void => {
        // A pause ends the engine but not the session: bank this session's settled text and
        // restart unless `stop()` asked for it. Banking it is what makes the words
        // survive the restart.
        if (!stopping) {
          committed += sessionFinal;
          sessionFinal = "";
          try {
            current.start();
            return;
          } catch {
            // Already started, or the engine refused: fall through and end the session.
          }
        }
        end();
      };

      try {
        current.start();
      } catch {
        handlers.onError?.(tr("Could not start dictation."));
        end();
      }
    },

    stop(): void {
      // Not running, or a stop already on its way: a second tap changes nothing.
      if (!running || finish === null || watchdog !== null) return;
      stopping = true;
      const end = finish;
      const current = engine;
      // The engine gets a moment to deliver the last settled words and say it has ended; if it
      // says nothing (iOS Safari, or an engine already idle after a restart that never took),
      // it is aborted and the session ends anyway, so a tap on "Parar" always stops.
      watchdog = setTimeout(() => {
        watchdog = null;
        engineSpent = true;
        try {
          current.abort?.();
        } catch {
          // Nothing more to do: the session ends regardless.
        }
        end();
      }, STOP_GRACE_MS);
      try {
        current.stop();
      } catch {
        // `stop()` on an idle engine may throw; the watchdog ends the session.
      }
    },
  };
}
