/**
 * The body of `POST /api/atlas/chat`: reads the Hermes session stream and writes the
 * reduced event set to the browser (docs/02 §10, ADR-0025 D4).
 *
 * Lifecycle rules:
 *  - exactly one `done` or `error` ends the stream, then it closes;
 *  - the client going away (request signal or stream `cancel()`) stops the run upstream, once, and
 *    only when no terminal event has been seen; the upstream fetch is always aborted. When the run
 *    id is not known yet (Stop pressed before Hermes' first frame was read), the browser side
 *    closes at once but the upstream is read on for up to `runIdGraceMs`, silently, so the run can
 *    still be stopped as soon as its `run.started` arrives;
 *  - the whole turn is capped at `timeoutMs`: then the run is stopped and `error: timeout` is sent;
 *  - the upstream connection dropping mid-turn ends with `error: stream_ended` (and a stop);
 *  - `: ping` comments go out every `keepAliveMs` so no proxy closes an idle connection while a
 *    tool runs (the Hermes keep-alives are consumed by the parser).
 * The stop call never uses the aborted signal; its failure is swallowed (and reported to `onLog`).
 */
import {
  ATLAS_ERROR_MESSAGES,
  type AtlasChatEvent,
  type AtlasStreamErrorCode,
} from "./chat-contract";
import { runIdOf, toChatEvent } from "./chat-map";
import { parseHermesEvent } from "./hermes-schemas";
import { encodeSSE, encodeSSEComment, parseHermesSSE } from "./sse";

export const KEEP_ALIVE_MS = 15_000;
/** How long a client that left before the run id was known waits on upstream for that id. */
export const RUN_ID_GRACE_MS = 10_000;

/** One outgoing frame: `event: <type>` and the whole event as JSON. */
export function encodeChatEvent(event: AtlasChatEvent): string {
  return encodeSSE(event.type, JSON.stringify(event));
}

export interface ChatProxyOptions {
  /** The Hermes SSE body. */
  readonly upstream: ReadableStream<Uint8Array>;
  /** Aborts the upstream fetch (closes the connection to Hermes). */
  readonly abortUpstream: () => void;
  /** The incoming request's signal (fires when the browser goes away). */
  readonly clientSignal?: AbortSignal;
  /** Whole-turn budget. */
  readonly timeoutMs: number;
  /** `POST /v1/runs/{run_id}/stop`, with its own budget. */
  readonly stopRun: (runId: string) => Promise<void>;
  /** Frames sent before anything from upstream (the `session` event). */
  readonly initial?: readonly AtlasChatEvent[];
  readonly keepAliveMs?: number;
  /** See `RUN_ID_GRACE_MS`. */
  readonly runIdGraceMs?: number;
  /** Diagnostics (event names only, never payloads). */
  readonly onLog?: (event: string, fields: Record<string, unknown>) => void;
}

export function proxyChatStream(options: ChatProxyOptions): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const reader = new AbortController();
  const { clientSignal, onLog } = options;

  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  /** Everything torn down (upstream included). */
  let closed = false;
  /** Nothing more goes to the browser (it left, or the stream is over). */
  let clientGone = false;
  let terminal = false;
  let stopSent = false;
  let runId: string | null = null;
  let turnTimer: ReturnType<typeof setTimeout> | undefined;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let graceTimer: ReturnType<typeof setTimeout> | undefined;

  const write = (chunk: string): void => {
    if (closed || clientGone || controller === null) return;
    try {
      controller.enqueue(encoder.encode(chunk));
    } catch {
      // The consumer is gone; `cancel()` takes care of the rest.
    }
  };
  const send = (event: AtlasChatEvent): void => write(encodeChatEvent(event));
  const fail = (code: AtlasStreamErrorCode): void => {
    terminal = true;
    send({ type: "error", code, message: ATLAS_ERROR_MESSAGES[code] });
  };

  const stopUpstreamRun = (why: string): void => {
    if (terminal || stopSent || runId === null) return;
    stopSent = true;
    const id = runId;
    onLog?.("atlas.chat.stop", { why });
    options.stopRun(id).catch(() => onLog?.("atlas.chat.stop_failed", { why }));
  };

  /** Ends the browser side only; the upstream may still be read (see `onClientGone`). */
  const closeClient = (): void => {
    if (clientGone) return;
    clientGone = true;
    clearInterval(pingTimer);
    clientSignal?.removeEventListener("abort", onClientGone);
    try {
      controller?.close();
    } catch {
      // Already closed or errored by the consumer.
    }
  };

  const finish = (): void => {
    if (closed) return;
    closeClient();
    closed = true;
    clearTimeout(turnTimer);
    clearTimeout(graceTimer);
    reader.abort();
    options.abortUpstream();
  };

  function onClientGone(): void {
    if (closed) return;
    if (runId === null && !terminal) {
      // Hermes sends `run.started` first, but it may not have been read yet: read on (nothing is
      // forwarded) until it comes, then stop the run. Without it there is nothing to stop.
      closeClient();
      graceTimer ??= setTimeout(finish, options.runIdGraceMs ?? RUN_ID_GRACE_MS);
      return;
    }
    stopUpstreamRun("client_abort");
    finish();
  }

  const streamedIds = new Set<string>();
  let streamedWithoutId = false;

  async function pump(): Promise<void> {
    try {
      for await (const frame of parseHermesSSE(options.upstream, { signal: reader.signal })) {
        if (closed) return;
        const parsed = parseHermesEvent(frame);
        if (parsed.kind === "unknown")
          onLog?.("atlas.chat.dropped", { event: parsed.name.slice(0, 64) });

        const seenRun = runIdOf(parsed);
        if (seenRun !== null && runId === null) runId = seenRun;
        if (clientGone && runId !== null) {
          onClientGone();
          return;
        }

        const out = toChatEvent(parsed, {
          runId,
          streamed: { ids: streamedIds, withoutId: streamedWithoutId },
        });
        if (out === null) continue;
        if (out.type === "delta") {
          if (out.message_id === undefined) streamedWithoutId = true;
          else streamedIds.add(out.message_id);
        }
        if (out.type === "run") {
          if (out.run_id !== runId) continue; // a second run.started for another run: ignore
        }
        send(out);
        if (out.type === "done" || out.type === "error") {
          terminal = true;
          finish();
          return;
        }
      }
      if (closed) return;
      // Hermes closed the stream without a terminal event.
      stopUpstreamRun("upstream_ended");
      fail("stream_ended");
      finish();
    } catch {
      if (closed) return;
      stopUpstreamRun("upstream_error");
      fail("stream_ended");
      finish();
    }
  }

  return new ReadableStream<Uint8Array>({
    start(ctrl) {
      controller = ctrl;
      for (const event of options.initial ?? []) send(event);

      if (clientSignal?.aborted === true) {
        // Gone before the stream began: only the run id is still wanted from upstream.
        onClientGone();
      } else {
        clientSignal?.addEventListener("abort", onClientGone, { once: true });
        turnTimer = setTimeout(() => {
          if (closed) return;
          stopUpstreamRun("timeout");
          fail("timeout");
          finish();
        }, options.timeoutMs);
        pingTimer = setInterval(
          () => write(encodeSSEComment("ping")),
          options.keepAliveMs ?? KEEP_ALIVE_MS,
        );
      }

      void pump();
    },
    cancel() {
      onClientGone();
    },
  });
}
