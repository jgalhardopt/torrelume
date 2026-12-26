"use client";

/**
 * Report a browser error to the structured server log (`POST /api/log`).
 *
 * Deliberately defensive: a reporter that throws while reporting would be worse than the error it
 * is describing. It never throws, never blocks, is capped per page load and de-duplicates by
 * message so a render loop cannot flood the route. No cookies or DOM are sent — just the message,
 * a bounded stack, the URL and the user agent.
 */

export interface ClientErrorContext {
  /** A short slug (e.g. `route.error`, `window.error`) recorded as `client_event`. */
  readonly event: string;
  /** The component/route that failed, when known. */
  readonly route?: string;
}

const MAX_PER_PAGE = 8;
const reported = new Set<string>();
let count = 0;

function toError(value: unknown): Error {
  if (value instanceof Error) return value;
  if (typeof value === "string") return new Error(value);
  try {
    return new Error(JSON.stringify(value) ?? "Unknown client error");
  } catch {
    return new Error("Unknown client error");
  }
}

/**
 * A share token lives in the URL path, and a crash on a guest page must not write it to the log.
 * Query strings are dropped entirely; a `/share/<token>` or `/api/share/<token>` segment is
 * replaced with `[redacted]`.
 */
function safeUrl(href: string): string {
  try {
    const url = new URL(href);
    const pathname = url.pathname.replace(/(\/(?:api\/)?share\/)[^/]+/, "$1[redacted]");
    return `${url.origin}${pathname}`;
  } catch {
    return "[unparseable]";
  }
}

export function reportClientError(error: unknown, context: ClientErrorContext): void {
  if (typeof window === "undefined") return;
  if (count >= MAX_PER_PAGE) return;

  const { message, stack } = toError(error);
  const key = `${context.event}:${message}`;
  if (reported.has(key)) return;
  reported.add(key);
  count += 1;

  const payload = {
    level: "error" as const,
    event: context.event,
    message: message.slice(0, 2_000),
    ...(stack === undefined ? {} : { stack: stack.slice(0, 8_000) }),
    url: safeUrl(window.location.href),
    ...(context.route === undefined ? {} : { route: context.route }),
    userAgent: navigator.userAgent.slice(0, 500),
  };

  try {
    void fetch("/api/log", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    /* never let reporting throw */
  }
}
