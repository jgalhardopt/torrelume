/**
 * Structured JSON logging for every torrelume route handler.
 *
 * `log(level, event, fields)` writes one JSON line: `info`/`debug`/`warn` go to
 * stdout via `console.info`, `error` goes to stderr via `console.error`. Fields
 * are redacted before serialisation so a stray API key never lands in a log
 * aggregator. `withRequestLog` wraps a route handler: it times the call, writes
 * the line, and turns any unexpected throw into the standard
 * `{ error: { code: 'internal_error', message: 'Internal error' } }` envelope
 * (logged separately, with a stack, to stderr — never to the caller).
 */
import { NextResponse } from "next/server";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

/**
 * Matches a field *name* that should never appear in a log line, e.g. `apiKey`,
 * `x-torrelume-secret`, `authorization`, `x-webhook-signature-v2` (the HMAC
 * of a body is a credential-grade value — it proves possession of the route
 * secret for that body — so it is redacted alongside the secrets themselves).
 */
const SENSITIVE_KEY_RE =
  /key|token|secret|authorization|password|signature|hmac|cookie|credential|bearer/i;

/**
 * Credential *values*, wherever they show up: inside an error message, a URL, an unrelated field.
 * Our own keys, and the ones the integrations use.
 */
const SECRET_VALUES: readonly RegExp[] = [
  /gsk_[A-Za-z0-9_-]+/g,
  // OpenAI, Anthropic, OpenRouter, DeepSeek, Qwen · Google
  /\bsk-[A-Za-z0-9_-]{12,}/g,
  /\bAIza[A-Za-z0-9_-]{20,}/g,
  // GitHub · Supabase · Slack · AWS
  /\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{20,}/g,
  /\bsb(?:p|_secret|_publishable)_[A-Za-z0-9_-]{10,}/g,
  /\bxox[a-z]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  // JWT · Telegram bot token
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+/g,
  /(?<!\d)\d{6,12}:[A-Za-z0-9_-]{30,}/g,
  // By position: an Authorization value, a query parameter, a password in a URL
  /(?<=\bBearer\s)[A-Za-z0-9._~+/=-]{8,}/gi,
  /(?<=[?&](?:key|api_?key|token|access_token|secret)=)[^&\s"']+/gi,
  /(?<=:\/\/[^\s/:@]*:)[^\s/@]+(?=@)/g,
];

const REDACTED = "[redacted]";

function currentThreshold(): number {
  const raw = (process.env.LOG_LEVEL ?? "info").toLowerCase().trim();
  const level = (raw in LEVEL_WEIGHT ? raw : "info") as LogLevel;
  return LEVEL_WEIGHT[level];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function redactValue(value: unknown): unknown {
  if (typeof value === "string") {
    return SECRET_VALUES.reduce((text, pattern) => text.replace(pattern, REDACTED), value);
  }
  if (Array.isArray(value)) return value.map(redactValue);
  if (isPlainObject(value)) return redactObject(value);
  return value;
}

/** Exported for the unit tests; also used internally before every write. */
export function redactObject(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    out[key] = SENSITIVE_KEY_RE.test(key) ? REDACTED : redactValue(value);
  }
  return out;
}

/**
 * Writes one JSON line: `{ ts, level, event, ...redacted(fields) }`. Suppressed
 * entirely when `level` is below `LOG_LEVEL` (default `info`), so nothing is
 * allocated or redacted for a line nobody will read.
 *
 * An `error` line is also forwarded, best-effort, to
 * `N8N_ERROR_WEBHOOK_URL` (the n8n error-alert workflow) so an automated alert
 * can fire on a host without a log drain.
 */
export function log(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
  if (LEVEL_WEIGHT[level] < currentThreshold()) return;

  const redacted = redactObject(fields);
  const line = {
    ts: new Date().toISOString(),
    level,
    event,
    ...redacted,
  };

  let serialized: string;
  try {
    serialized = JSON.stringify(line);
  } catch {
    // A field that can't be serialised (e.g. a circular structure) must not
    // take the process down or swallow the line — fall back to the bare shape.
    serialized = JSON.stringify({ ts: line.ts, level, event });
  }

  if (level === "error") {
    console.error(serialized);
    void forwardToN8n(event, redacted);
  } else {
    console.info(serialized);
  }
}

/**
 * Fire-and-forget forwarding to the n8n error workflow. There is no retry and
 * no logging of its own failure: the line is already on stdout, and a reporting
 * channel that reports its own failures is a loop waiting to happen. A bounded
 * timeout keeps a slow n8n from pinning the request that produced the error.
 */
async function forwardToN8n(event: string, fields: Record<string, unknown>): Promise<void> {
  const url = process.env.N8N_ERROR_WEBHOOK_URL;
  if (url === undefined || url.length === 0) return;

  const secret = process.env.N8N_ERROR_WEBHOOK_SECRET;
  try {
    await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(secret === undefined || secret.length === 0
          ? {}
          : { "x-torrelume-log-secret": secret }),
      },
      body: JSON.stringify({ ts: new Date().toISOString(), event, ...fields }),
      signal: AbortSignal.timeout(3_000),
    });
  } catch {
    /* best effort */
  }
}

function levelForStatus(status: number): LogLevel {
  if (status >= 500) return "error";
  if (status >= 400) return "warn";
  return "info";
}

export interface LoggedResponse {
  response: NextResponse;
  /**
   * Extra fields folded into the request's single log line (e.g. `outcome.log`).
   * Typed as `object` rather than `Record<string, unknown>` so a concrete
   * interface (no index signature — `IngestLog`, `MonitorLog`, …) can be passed
   * straight through without a cast.
   */
  fields?: object;
}

/**
 * Wraps a Next.js route handler so every call produces exactly one structured
 * log line. `route` is both the log `event` and the `route` field. The
 * `request_id` comes from the `x-request-id` header when the caller set one
 * (Hermes/n8n can propagate it end to end), otherwise a fresh uuid.
 *
 * The wrapped function keeps the original arity: a zero-argument handler (the
 * `/api/health` probe) stays zero-argument, because `withRequestLog` forwards
 * `...args` rather than declaring its own parameter list.
 */
export function withRequestLog<A extends unknown[]>(
  route: string,
  handler: (...args: A) => Promise<LoggedResponse>,
): (...args: A) => Promise<NextResponse> {
  return async (...args: A): Promise<NextResponse> => {
    const startedAt = Date.now();
    const request = args[0] instanceof Request ? args[0] : undefined;
    const requestId = request?.headers.get("x-request-id") ?? crypto.randomUUID();

    try {
      const { response, fields } = await handler(...args);
      log(levelForStatus(response.status), route, {
        route,
        request_id: requestId,
        status: response.status,
        duration: Date.now() - startedAt,
        ...(fields as Record<string, unknown> | undefined),
      });
      return response;
    } catch (error) {
      log("error", route, {
        route,
        request_id: requestId,
        status: 500,
        duration: Date.now() - startedAt,
        error: "internal_error",
        message: error instanceof Error ? error.message : "unknown",
        stack: error instanceof Error ? error.stack : undefined,
      });
      return NextResponse.json(
        { error: { code: "internal_error", message: "Internal error" } },
        { status: 500 },
      );
    }
  };
}
