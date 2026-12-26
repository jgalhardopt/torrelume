/**
 * Server-Sent Events, both ways (ADR-0025).
 *
 * `parseSSE` reads a `text/event-stream` body (the Hermes session chat stream on the server, and
 * torrelume's own `/api/atlas/chat` stream in the browser) and yields one `{ event, data }` per
 * dispatched event, following the WHATWG event-stream rules that matter here:
 *  - lines end in LF, CRLF or CR, and a CRLF may be split across two chunks;
 *  - several `data:` lines join with "\n"; one leading space after the colon is dropped;
 *  - a line starting with `:` is a comment (Hermes sends `: keep-alive` every 10 s) and is skipped;
 *  - a blank line dispatches; an event with no `data` is not dispatched; `event` defaults to "message";
 *  - an unfinished event when the stream ends is dropped.
 * Event names are passed through as they are, known or not; deciding what to keep is the caller's job.
 *
 * Pure (no `server-only`): it runs in the browser too.
 */

export interface SSEMessage {
  /** The `event:` field, or "message" when the frame had none. */
  readonly event: string;
  /** The `data:` lines joined with "\n" (usually one JSON document). */
  readonly data: string;
  /** The `id:` field, when present. */
  readonly id?: string;
}

export interface ParseSSEOptions {
  /** Aborting it cancels the reader, which ends the iteration quietly. */
  readonly signal?: AbortSignal;
}

/** Response headers for an SSE stream that must not be cached or buffered by a proxy. */
export const SSE_HEADERS: Readonly<Record<string, string>> = {
  "content-type": "text/event-stream; charset=utf-8",
  "cache-control": "no-store, no-transform",
  "x-accel-buffering": "no",
  connection: "keep-alive",
};

/** Async iterator of the events in `stream`. */
export async function* parseSSE(
  stream: ReadableStream<Uint8Array>,
  options: ParseSSEOptions = {},
): AsyncGenerator<SSEMessage, void, undefined> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const { signal } = options;

  let buffer = "";
  let eventName = "";
  let dataLines: string[] = [];
  let lastId: string | undefined;
  let ended = false;

  const onAbort = (): void => {
    reader.cancel(signal?.reason).catch(() => undefined);
  };
  if (signal !== undefined) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  /** Applies one line; returns the event it dispatches, if any. */
  const takeLine = (line: string): SSEMessage | null => {
    if (line === "") {
      const out =
        dataLines.length > 0
          ? {
              event: eventName === "" ? "message" : eventName,
              data: dataLines.join("\n"),
              ...(lastId !== undefined ? { id: lastId } : {}),
            }
          : null;
      eventName = "";
      dataLines = [];
      return out;
    }
    if (line.startsWith(":")) return null;

    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);

    if (field === "event") eventName = value;
    else if (field === "data") dataLines.push(value);
    else if (field === "id" && !value.includes("\0")) lastId = value;
    // `retry` and unknown fields are ignored.
    return null;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (signal?.aborted === true) {
        ended = true;
        return;
      }
      if (done) {
        ended = true;
        buffer += decoder.decode();
      } else {
        buffer += decoder.decode(value, { stream: true });
      }

      for (;;) {
        const lf = buffer.indexOf("\n");
        const cr = buffer.indexOf("\r");
        let end: number;
        if (lf === -1 && cr === -1) break;
        if (cr === -1 || (lf !== -1 && lf < cr)) end = lf;
        else end = cr;

        let skip = 1;
        if (buffer[end] === "\r") {
          // A CR as the last character may be the first half of a CRLF still in flight.
          if (end === buffer.length - 1 && !ended) break;
          if (buffer[end + 1] === "\n") skip = 2;
        }

        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + skip);
        const message = takeLine(line);
        if (message !== null) yield message;
      }

      if (ended) return;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (!ended) reader.cancel().catch(() => undefined);
    else reader.releaseLock();
  }
}

/** Alias that reads better on the server, where the stream comes from Hermes. */
export const parseHermesSSE = parseSSE;

/**
 * One SSE frame. `data` is split on newlines into several `data:` lines, so any string survives;
 * the event name must be a single line.
 */
export function encodeSSE(event: string, data: string): string {
  if (/[\r\n]/.test(event)) throw new Error("SSE event name must be a single line");
  const lines = data.split(/\r\n|\r|\n/).map((line) => `data: ${line}`);
  return `event: ${event}\n${lines.join("\n")}\n\n`;
}

/** An SSE comment frame (a keep-alive the client ignores). */
export function encodeSSEComment(text = "ping"): string {
  return `: ${text.replace(/[\r\n]+/g, " ")}\n\n`;
}
