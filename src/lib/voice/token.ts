/**
 * Minting the Gemini ephemeral token (docs/02 §11.1, ADR-0029 D2 + A2): `POST v1beta/auth_tokens`
 * with `x-goog-api-key`, `uses: 1`, `newSessionExpireTime` = now + 1 min, `expireTime` = the call's
 * end + 5 min (Google's maximum is < 20 h), and the whole setup in `bidiGenerateContentSetup` with
 * no `fieldMask`.
 *
 * The key is sent in a header only and never returned, logged or put in an error. Google's error
 * text is never forwarded (the route answers a fixed sentence).
 *
 * `customVocabulary` is optional (A2). If Google
 * refuses a setup that carries it (400), the mint is retried once without it, so a vocabulary the
 * API does not take never breaks every call; the log line says so (`vocabulary_dropped`).
 */
import { GEMINI_API_BASE, GEMINI_API_VERSION } from "./config";

export const MINT_TIMEOUT_MS = 10_000;
/** Google refuses an `expireTime` 20 h or more ahead. */
const MAX_LIFETIME_MS = 20 * 60 * 60 * 1000 - 60_000;
export const NEW_SESSION_MS = 60_000;

export type MintFailure = "misconfigured" | "offline" | "rejected";

export type MintResult =
  | {
      readonly ok: true;
      readonly token: string;
      readonly newSessionExpiresAt: string;
      readonly expiresAt: string;
      readonly vocabularyDropped: boolean;
    }
  | {
      readonly ok: false;
      readonly failure: MintFailure;
      readonly status?: number;
      /**
       * Google's `error.status` and the start of its message, for the server log only (never the
       * browser): a refused setup must be diagnosable at go-live. The key is cut out of it.
       */
      readonly detail?: string;
    };

export interface MintInput {
  readonly apiKey: string | null;
  readonly setup: Record<string, unknown>;
  /** `call_ends_at` + 5 min, capped below Google's maximum. */
  readonly expiresAt: Date;
  readonly now: Date;
  readonly fetch?: typeof fetch;
}

function withoutVocabulary(setup: Record<string, unknown>): Record<string, unknown> | null {
  const input = setup.inputAudioTranscription as Record<string, unknown> | undefined;
  if (input === undefined || !("customVocabulary" in input)) return null;
  const { customVocabulary: _drop, ...rest } = input;
  return { ...setup, inputAudioTranscription: rest };
}

async function mintOnce(
  input: MintInput,
  setup: Record<string, unknown>,
): Promise<{ status: number; body: unknown } | { status: 0 }> {
  const doFetch = input.fetch ?? fetch;
  const expireMs = Math.min(input.expiresAt.getTime(), input.now.getTime() + MAX_LIFETIME_MS);
  const body = {
    uses: 1,
    expireTime: new Date(expireMs).toISOString(),
    newSessionExpireTime: new Date(input.now.getTime() + NEW_SESSION_MS).toISOString(),
    bidiGenerateContentSetup: setup,
  };
  try {
    const response = await doFetch(`${GEMINI_API_BASE}/${GEMINI_API_VERSION}/auth_tokens`, {
      method: "POST",
      headers: { "x-goog-api-key": input.apiKey ?? "", "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(MINT_TIMEOUT_MS),
      cache: "no-store",
      redirect: "error",
    });
    let json: unknown = null;
    try {
      json = await response.json();
    } catch {
      json = null;
    }
    return { status: response.status, body: json };
  } catch {
    return { status: 0 };
  }
}

/** `INVALID_ARGUMENT: <first 200 characters>`, the key removed; undefined when there is none. */
export function errorDetail(body: unknown, apiKey: string): string | undefined {
  const error = (body as { error?: { status?: unknown; message?: unknown } } | null)?.error;
  if (error === undefined || error === null) return undefined;
  const status = typeof error.status === "string" ? error.status : "";
  const message = typeof error.message === "string" ? error.message : "";
  const text = `${status}${status && message ? ": " : ""}${message}`
    .split(apiKey)
    .join("[key]")
    .replace(/auth_tokens\/[A-Za-z0-9_.-]+/g, "auth_tokens/[token]")
    .replace(/[\p{Cc}]+/gu, " ")
    .slice(0, 200);
  return text === "" ? undefined : text;
}

export async function mintCallToken(input: MintInput): Promise<MintResult> {
  if (input.apiKey === null || input.apiKey === "") return { ok: false, failure: "misconfigured" };

  let vocabularyDropped = false;
  let answer = await mintOnce(input, input.setup);
  if (answer.status === 400) {
    const fallback = withoutVocabulary(input.setup);
    if (fallback !== null) {
      vocabularyDropped = true;
      answer = await mintOnce(input, fallback);
    }
  }

  if (answer.status === 0) return { ok: false, failure: "offline" };
  const { status } = answer;
  const detail = errorDetail("body" in answer ? answer.body : null, input.apiKey);
  const failed = (failure: MintFailure): MintResult => ({
    ok: false,
    failure,
    status,
    ...(detail !== undefined ? { detail } : {}),
  });
  if (status === 401 || status === 403) return failed("misconfigured");
  if (status >= 500) return failed("offline");
  if (status < 200 || status >= 300) return failed("rejected");

  const body = (("body" in answer ? answer.body : null) ?? {}) as Record<string, unknown>;
  const token = typeof body.name === "string" ? body.name : "";
  if (token === "") return { ok: false, failure: "offline", status };
  const iso = (value: unknown, fallback: number): string =>
    typeof value === "string" && !Number.isNaN(Date.parse(value))
      ? new Date(value).toISOString()
      : new Date(fallback).toISOString();
  return {
    ok: true,
    token,
    // Server now + 60 s, exactly what was asked (the call view corrects its clock with it).
    newSessionExpiresAt: new Date(input.now.getTime() + NEW_SESSION_MS).toISOString(),
    expiresAt: iso(
      body.expireTime,
      Math.min(input.expiresAt.getTime(), input.now.getTime() + MAX_LIFETIME_MS),
    ),
    vocabularyDropped,
  };
}
