"use client";

/**
 * "Ligar ao Atlas" (ADR-0029 D1): the "Ligar" button on `/atlas` and the full-screen
 * call view it opens. ⌘K ("Ligar ao Atlas") opens the view with `?ligar=1`, waiting for a tap:
 * iOS only starts audio inside a tap, so the call itself always starts from a button.
 *
 * The view is a projection of one `CallSession` (session.ts): the state ring (Teal listening;
 * Orange Atlas speaking, a tool running, reconnecting), live captions from both transcripts
 * (the owner Teal, Atlas neutral, tool chips Orange, a read-back waiting on the owner Terracotta), mute,
 * the timer against the per-call limit, the "Confirmar" tap a decision asks for, and a big
 * "Desligar". Every failure is a visible sentence.
 */
import { tr } from "@/i18n/atlas";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { useSearchParams } from "next/navigation";

import { useEscapeOverlay } from "@/components/overlay-stack";
import { Portal } from "@/components/portal";
import { BUTTON, BUTTON_PRIMARY, BUTTON_QUIET, cx, FOCUS_RING } from "@/components/ui";
import { announceDemoRefusal } from "@/lib/demo/announce";
import { DEMO_MODE } from "@/lib/demo/flag";
import { formatDateTime, formatMoney } from "@/lib/format";

import { httpCallApi, type CallApi } from "./api";
import { createAudioEngine } from "./audio";
import {
  browserWakeLock,
  CallSession,
  type Caption,
  type CallSnapshot,
  type RingState,
  type SocketLike,
} from "./session";

import "./call.css";

export interface CallDepsFactory {
  /** Synchronous: it runs inside the tap (the AudioContext must start there on iOS). */
  readonly createSession: () => CallSession;
  readonly api: CallApi;
}

export const browserCallDeps: CallDepsFactory = {
  createSession: () =>
    new CallSession({
      api: httpCallApi,
      audio: createAudioEngine(),
      // The DOM socket's handlers take DOM events; the session reads only `data`, `code`, `reason`.
      createSocket: (url) => new WebSocket(url) as unknown as SocketLike,
      wakeLock: browserWakeLock,
    }),
  api: httpCallApi,
};

/* ---------------------------------------------------------------------------------------------
 * The button on /atlas
 * ------------------------------------------------------------------------------------------- */

export function AtlasCallButton(props: AtlasCallButtonProps) {
  return DEMO_MODE ? <DemoCallButton /> : <LiveCallButton {...props} />;
}

/** A call needs a voice provider's key: the demo has none, and says so. */
function DemoCallButton() {
  const asked = useSearchParams()?.get("ligar") === "1";
  useEffect(() => {
    if (asked) announceDemoRefusal();
  }, [asked]);
  return (
    <button
      type="button"
      className={cx(BUTTON_PRIMARY, "shrink-0")}
      onClick={announceDemoRefusal}
      aria-label={tr("Call")}
      title={tr("Call")}
    >
      <PhoneIcon />
      <span aria-hidden="true" className="hidden sm:inline">
        {tr("Call")}
      </span>
    </button>
  );
}

type AtlasCallButtonProps = {
  /** `?ligar=1` (⌘K): open the view, waiting for the tap that starts the call. */
  readonly autoOpen?: boolean;
  readonly onAutoOpenHandled?: () => void;
  readonly deps?: CallDepsFactory;
};

function LiveCallButton({
  autoOpen = false,
  onAutoOpenHandled,
  deps = browserCallDeps,
}: AtlasCallButtonProps) {
  // ⌘K "Ligar ao Atlas" lands on `/atlas?ligar=1`. Read on the client so a second ⌘K on the
  // same mounted page opens it again (closing drops the parameter, which Next's hooks follow).
  const fromUrl = useSearchParams()?.get("ligar") === "1";
  const wantOpen = autoOpen || fromUrl;
  const [open, setOpen] = useState(wantOpen);
  const [session, setSession] = useState<CallSession | null>(null);
  const [seenWantOpen, setSeenWantOpen] = useState(wantOpen);
  if (wantOpen !== seenWantOpen) {
    setSeenWantOpen(wantOpen);
    if (wantOpen) setOpen(true);
  }

  const startCall = useCallback((): void => {
    // Inside the tap: the engine creates and resumes its AudioContext before anything awaits.
    const next = deps.createSession();
    setSession(next);
    setOpen(true);
    void next.start();
  }, [deps]);

  const close = useCallback((): void => {
    setOpen(false);
    setSession(null);
    if (onAutoOpenHandled !== undefined) onAutoOpenHandled();
    else dropLigarParam();
  }, [onAutoOpenHandled]);

  return (
    <>
      <button
        type="button"
        className={cx(BUTTON_PRIMARY, "shrink-0")}
        onClick={startCall}
        data-testid="atlas-call-open"
        aria-haspopup="dialog"
        aria-label={tr("Call")}
        title={tr("Call")}
      >
        <PhoneIcon />
        {/* The word from 40rem; on the phone the header is short of room. */}
        <span aria-hidden="true" className="hidden sm:inline">
          {tr("Call")}
        </span>
      </button>
      {open ? (
        <CallOverlay
          session={session}
          deps={deps}
          onSession={setSession}
          onStart={startCall}
          onClose={close}
        />
      ) : null}
    </>
  );
}

/** Closing the view opened by ⌘K drops `?ligar=1`, so a reload does not open it again. */
function dropLigarParam(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("ligar")) return;
  url.searchParams.delete("ligar");
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

/* ---------------------------------------------------------------------------------------------
 * The full-screen view
 * ------------------------------------------------------------------------------------------- */

const IDLE_SNAPSHOT: CallSnapshot = {
  phase: "idle",
  ring: "idle",
  captions: [],
  muted: false,
  startedAt: null,
  endsAt: null,
  tap: null,
  readback: null,
  error: null,
  notice: null,
  summary: null,
  endReason: null,
};

const noopSubscribe = (): (() => void) => () => undefined;
const idleSnapshot = (): CallSnapshot => IDLE_SNAPSHOT;

function useCallSnapshot(session: CallSession | null): CallSnapshot {
  return useSyncExternalStore(
    session?.subscribe ?? noopSubscribe,
    session?.getSnapshot ?? idleSnapshot,
    idleSnapshot,
  );
}

const pendingDispose = new WeakMap<CallSession, ReturnType<typeof setTimeout>>();

const RING_LABEL: Readonly<Record<RingState, string>> = {
  idle: tr("Ready"),
  connecting: tr("Connecting…"),
  listening: tr("Listening"),
  speaking: tr("Atlas speaking"),
  working: tr("Working…"),
  reconnecting: tr("Reconnecting…"),
};

export function CallOverlay({
  session,
  deps,
  onSession,
  onStart,
  onClose,
}: {
  readonly session: CallSession | null;
  readonly deps: CallDepsFactory;
  readonly onSession: (session: CallSession) => void;
  readonly onStart: () => void;
  readonly onClose: () => void;
}) {
  const snapshot = useCallSnapshot(session);
  const live = snapshot.phase === "live" || snapshot.phase === "starting";
  const [endingOther, setEndingOther] = useState(false);

  // Escape closes the view only when no call is running: a stray key must not hang up.
  useEscapeOverlay(() => {
    if (!live && snapshot.phase !== "ending") onClose();
  });

  // `pagehide` → hang up with a beacon. Hidden → noted only; visible again → resume the audio
  // context and the wake lock.
  useEffect(() => {
    if (session === null) return;
    // StrictMode (dev) unmounts and remounts once: a remount of the same session cancels the
    // dispose its first cleanup scheduled, so the call survives the simulated unmount.
    const pending = pendingDispose.get(session);
    if (pending !== undefined) {
      clearTimeout(pending);
      pendingDispose.delete(session);
    }
    const onVisibility = (): void => {
      if (document.visibilityState === "hidden") session.onPageHidden();
      else session.onPageVisible();
    };
    // Only a page that goes away ends the call; a hidden tab keeps it (desktop mics keep working).
    const onPageHide = (): void => session.onPageClosed();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", onPageHide);
      // A real unmount (client navigation, the view closing) never leaves a call open.
      pendingDispose.set(
        session,
        setTimeout(() => {
          pendingDispose.delete(session);
          session.dispose();
        }, 0),
      );
    };
  }, [session]);

  const endOtherAndCall = useCallback(
    async (otherCallId: string): Promise<void> => {
      // Created inside the tap (iOS audio), started once the other call is closed.
      const next = deps.createSession();
      setEndingOther(true);
      await deps.api.end({
        call_id: otherCallId,
        client_now: new Date().toISOString(),
        end_reason: "connection_lost",
      });
      setEndingOther(false);
      onSession(next);
      void next.start();
    },
    [deps, onSession],
  );

  return (
    <Portal>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={tr("Call with Atlas")}
        data-testid="atlas-call"
        data-phase={snapshot.phase}
        className="bg-bg fixed inset-0 z-50 flex flex-col pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
      >
        <header className="border-border flex items-center gap-3 border-b px-4 py-3">
          <h2 className="text-text min-w-0 flex-1 truncate text-base font-semibold">
            {tr("Call with Atlas")}
          </h2>
          <CallTimer snapshot={snapshot} />
          {live || snapshot.phase === "ending" ? null : (
            <button type="button" className={BUTTON_QUIET} onClick={onClose}>
              {tr("Close")}
            </button>
          )}
        </header>

        <div className="flex min-h-0 flex-1 flex-col items-center gap-4 px-4 pt-6">
          <div
            className="call-ring bg-bg-elev flex size-36 shrink-0 items-center justify-center rounded-full sm:size-44"
            data-testid="atlas-call-ring"
            data-state={snapshot.ring}
          >
            <span
              className={cx(
                "text-sm font-medium",
                snapshot.ring === "listening"
                  ? "text-teal"
                  : snapshot.ring === "idle"
                    ? "text-text-muted"
                    : "text-orange",
              )}
              aria-live="polite"
            >
              {snapshot.phase === "ended" ? tr("Ended") : RING_LABEL[snapshot.ring]}
            </span>
          </div>

          {snapshot.notice === null ? null : (
            <p className="text-orange text-sm" role="status" data-testid="atlas-call-notice">
              {snapshot.notice}
            </p>
          )}

          <Captions captions={snapshot.captions} />

          {snapshot.readback === null ? null : (
            <div
              className="border-orange/60 bg-orange/10 w-full max-w-reading space-y-1 rounded-[var(--radius-panel)] border p-4"
              data-testid="atlas-call-readback"
              role="status"
            >
              <p className="text-orange text-xs font-medium">
                {tr("Waiting for your “yes” or “no”")}
              </p>
              <p className="text-text text-base leading-relaxed">{snapshot.readback.text}</p>
            </div>
          )}

          {snapshot.tap === null ? null : (
            <div
              className="border-terracotta/60 bg-terracotta/10 w-full max-w-reading space-y-3 rounded-[var(--radius-panel)] border p-4"
              data-testid="atlas-call-confirm"
            >
              <p className="text-text text-sm leading-relaxed">{snapshot.tap.readback}</p>
              {snapshot.tap.command === undefined ? null : (
                <pre
                  className="border-border bg-bg-elev text-text overflow-x-auto rounded-[var(--radius-control)] border p-2 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]"
                  data-testid="atlas-call-confirm-command"
                >
                  {snapshot.tap.command}
                </pre>
              )}
              <button
                type="button"
                className={cx(
                  "control rounded-control border-terracotta bg-terracotta/20 text-terracotta hover:bg-terracotta/30 inline-flex w-full items-center justify-center border px-4 text-base font-semibold",
                  FOCUS_RING,
                )}
                disabled={snapshot.tap.busy}
                onClick={() => void session?.confirmTap()}
              >
                {snapshot.tap.busy ? tr("Confirming…") : tr("Confirm")}
              </button>
            </div>
          )}

          <EndPanel
            snapshot={snapshot}
            endingOther={endingOther}
            onStart={onStart}
            onEndOther={(id) => void endOtherAndCall(id)}
          />
        </div>

        <footer className="border-border space-y-3 border-t px-4 pt-4 pb-4">
          {live ? (
            <div className="flex items-center justify-center gap-4">
              <button
                type="button"
                className={cx(BUTTON, "min-w-28", snapshot.muted && "border-orange text-orange")}
                aria-pressed={snapshot.muted}
                onClick={() => session?.toggleMute()}
                data-testid="atlas-call-mute"
              >
                {snapshot.muted ? tr("Unmute") : tr("Mute")}
              </button>
              <button
                type="button"
                className={cx(
                  "bg-terracotta text-bg hover:bg-orange inline-flex h-16 min-w-40 items-center justify-center gap-2 rounded-full px-6 text-base font-semibold transition-colors",
                  FOCUS_RING,
                )}
                onClick={() => void session?.hangUp("hangup")}
                data-testid="atlas-call-hangup"
              >
                <PhoneIcon />
                {tr("Hang up")}
              </button>
            </div>
          ) : snapshot.phase === "idle" ? (
            <div className="flex justify-center">
              <button
                type="button"
                className={cx(
                  "bg-teal text-bg hover:bg-teal-dim inline-flex h-16 min-w-40 items-center justify-center gap-2 rounded-full px-6 text-base font-semibold transition-colors",
                  FOCUS_RING,
                )}
                onClick={onStart}
                data-testid="atlas-call-start"
              >
                <PhoneIcon />
                {tr("Call")}
              </button>
            </div>
          ) : null}
          <p className="text-text-muted text-center text-xs leading-relaxed">
            {tr(
              "Keep the screen on: on iPhone, locking the screen or switching apps turns off the microphone and ends the call.",
            )}
          </p>
        </footer>
      </div>
    </Portal>
  );
}

function CallTimer({ snapshot }: { readonly snapshot: CallSnapshot }) {
  const [now, setNow] = useState(() => Date.now());
  const running = snapshot.phase === "live" && snapshot.startedAt !== null;
  useEffect(() => {
    if (!running) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [running]);
  // After the call the summary says how long it lasted.
  if (!running || snapshot.startedAt === null || snapshot.endsAt === null) return null;
  const elapsed = Math.max(0, now - snapshot.startedAt);
  const left = Math.max(0, snapshot.endsAt - now);
  return (
    <p className="font-mono text-sm tabular-nums" data-testid="atlas-call-timer">
      <span className="text-text">{clock(elapsed)}</span>
      <span className={cx("ml-2", left <= 120_000 ? "text-orange" : "text-text-muted")}>
        {tr("{left} left", { left: clock(left) })}
      </span>
    </p>
  );
}

function clock(ms: number): string {
  const total = Math.floor(ms / 1000);
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

function Captions({ captions }: { readonly captions: readonly Caption[] }) {
  const ref = useRef<HTMLOListElement | null>(null);
  useEffect(() => {
    const list = ref.current;
    if (list !== null && typeof list.scrollTo === "function")
      list.scrollTo({ top: list.scrollHeight });
  }, [captions]);
  if (captions.length === 0) return <div className="min-h-0 flex-1" />;
  return (
    <ol
      ref={ref}
      aria-label={tr("Call captions")}
      aria-live="polite"
      data-testid="atlas-call-captions"
      className="w-full max-w-reading min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain pb-2"
    >
      {captions.map((caption) => (
        <CaptionRow key={caption.id} caption={caption} />
      ))}
    </ol>
  );
}

function CaptionRow({ caption }: { readonly caption: Caption }) {
  if (caption.kind === "tool") {
    return (
      <li data-testid="atlas-call-tool" data-state={caption.state}>
        <span
          className={cx(
            "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs",
            caption.state === "waiting"
              ? "border-terracotta/60 text-terracotta"
              : caption.state === "failed"
                ? "border-border text-text-muted"
                : caption.state === "done"
                  ? "border-border text-text-muted"
                  : "border-orange/60 text-orange",
          )}
        >
          {caption.text}
        </span>
      </li>
    );
  }
  return (
    <li
      data-testid="atlas-call-caption"
      data-role={caption.kind}
      className={cx(
        "text-base leading-relaxed break-words",
        caption.kind === "user"
          ? "text-teal text-right"
          : caption.kind === "note"
            ? "text-text-muted text-sm"
            : "text-text",
      )}
    >
      <span className="sr-only">
        {caption.kind === "user" ? tr("You: ") : caption.kind === "atlas" ? "Atlas: " : ""}
      </span>
      {caption.text}
    </li>
  );
}

function EndPanel({
  snapshot,
  endingOther,
  onStart,
  onEndOther,
}: {
  readonly snapshot: CallSnapshot;
  readonly endingOther: boolean;
  readonly onStart: () => void;
  readonly onEndOther: (callId: string) => void;
}) {
  if (snapshot.phase !== "ended" && snapshot.phase !== "ending") return null;
  const error = snapshot.error;
  const summary = snapshot.summary;
  const body: ReactNode[] = [];

  if (error !== null) {
    body.push(
      <p
        key="error"
        role="alert"
        className="text-terracotta text-sm leading-relaxed"
        data-testid="atlas-call-error"
      >
        {error.message}
        {error.code === "call_limit" && error.resetsAt
          ? tr(" Available again: {resetsAt}.", { resetsAt: formatDateTime(error.resetsAt) })
          : ""}
      </p>,
    );
  }
  if (snapshot.phase === "ending") {
    body.push(
      <p key="ending" className="text-text-muted text-sm">
        {tr("Ending the call…")}
      </p>,
    );
  }
  if (summary !== null) {
    body.push(
      <p key="summary" className="text-text-muted text-sm" data-testid="atlas-call-summary">
        {summary.cost_estimated
          ? tr("{seconds} call · {cost_eur} (estimate)", {
              seconds: duration(summary.seconds),
              cost_eur: formatMoney(summary.cost_eur),
            })
          : tr("{seconds} call · {cost_eur}", {
              seconds: duration(summary.seconds),
              cost_eur: formatMoney(summary.cost_eur),
            })}
      </p>,
    );
  }

  return (
    <div className="w-full max-w-reading space-y-3 text-center">
      {body}
      {snapshot.phase === "ended" ? (
        <div className="flex flex-wrap justify-center gap-2">
          {error?.code === "call_active" && error.otherCallId !== undefined ? (
            <button
              type="button"
              className={BUTTON_PRIMARY}
              disabled={endingOther}
              onClick={() => onEndOther(error.otherCallId as string)}
              data-testid="atlas-call-end-other"
            >
              {endingOther ? tr("Ending the other call…") : tr("End the other call and connect")}
            </button>
          ) : error?.code === "call_limit" ? null : (
            <button
              type="button"
              className={BUTTON_PRIMARY}
              onClick={onStart}
              data-testid="atlas-call-again"
            >
              {tr("Call again")}
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}

function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(s / 60);
  return minutes === 0 ? `${s} s` : `${minutes} min ${s % 60} s`;
}

function PhoneIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className="size-4"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />
    </svg>
  );
}
