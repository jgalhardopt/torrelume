/**
 * Keep credentials out of everything the sentinel writes: log lines, alert texts,
 * event details, heartbeat details. Defence in depth: no code path hands a secret to these
 * sinks on purpose, but event summaries can come from other parts of the app and error messages
 * from libraries, so every outgoing string goes through `redactSecrets` first.
 */

const PATTERNS: readonly RegExp[] = [
  /gsk_[A-Za-z0-9_-]{4,}/g, // torrelume API / mandate keys
  /sk-bf-[A-Za-z0-9_-]{4,}/g, // Bifrost virtual keys
  /sk-ant-[A-Za-z0-9_-]{8,}/g, // Anthropic API keys and OAuth tokens
  /sk-or-[A-Za-z0-9_-]{8,}/g, // OpenRouter
  /sk-[A-Za-z0-9]{20,}/g, // DeepSeek / OpenAI style
  /AIza[0-9A-Za-z_-]{20,}/g, // Google API keys
  /gh[pousr]_[A-Za-z0-9]{20,}/g, // GitHub tokens
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /xox[abpr]-[A-Za-z0-9-]{10,}/g, // Slack
  /AKIA[0-9A-Z]{16}/g, // AWS access key ids
  /(?<![0-9])\d{6,12}:[A-Za-z0-9_-]{30,}/g, // Telegram bot tokens
  /\/bot[^/\s]{8,}/g, // … and the Bot API path that carries one
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWTs (Supabase keys)
  /\b(?:postgres(?:ql)?|https?|smtps?):\/\/[^\s:@/]+:[^\s@/]+@/gi, // user:password@ in URLs
  /\b(?:Basic|Bearer)\s+[A-Za-z0-9+/=._-]{8,}/g, // Authorization header values
];

export const REDACTED = "[redacted]";

export function redactSecrets(value: string): string {
  let out = value;
  for (const pattern of PATTERNS) out = out.replace(pattern, REDACTED);
  return out;
}

/** Deep copy with every string redacted and every key that names a secret dropped to "[redacted]". */
export function redactDeep(value: unknown, depth = 0): unknown {
  if (depth > 8) return REDACTED;
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, depth + 1));
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[key] = SECRET_KEY_RE.test(key) ? REDACTED : redactDeep(inner, depth + 1);
    }
    return out;
  }
  return value;
}

const SECRET_KEY_RE = /^(?:value|key|token|secret|password|pass|authorization|api_key|apikey)$/i;

/** A one-line, length-capped, redacted description of an error: never a stack, never a body. */
export function describeError(error: unknown, max = 200): string {
  const raw =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : typeof error === "string"
        ? error
        : "unknown error";
  const flat = redactSecrets(raw.replace(/\s+/g, " ").trim());
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}
