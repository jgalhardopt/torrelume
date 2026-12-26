/**
 * The browser-facing contract of `/api/atlas/call/*` (docs/02 §11, ADR-0029 + A1, A2).
 *
 * Client-safe (no `server-only`, no env): the call view may import the request schemas,
 * the response types and the fixed messages from here; the route handlers use the same
 * definitions, so both sides cannot drift.
 */
import { tr } from "@/i18n/voice";
import { z } from "zod";

/* ----------------------------------------------------------------------------------------------
 * Limits of the envelope (§11)
 * -------------------------------------------------------------------------------------------- */

/** Every call route body ≤ 64 KB; `transcript` and `end` ≤ 60 KB (a `sendBeacon` fits). */
export const CALL_BODY_MAX = 64 * 1024;
export const CALL_BEACON_BODY_MAX = 60 * 1024;
/** `ToolRequest.args`: a JSON object ≤ 16 KB. */
export const TOOL_ARGS_MAX = 16 * 1024;
export const CALL_MODEL = "gemini-4-live" as const;

const uuid = z.uuid();
/** The browser's clock (ISO-8601 with offset or `Z`). */
const isoDateTime = z.iso.datetime({ offset: true });

/* ----------------------------------------------------------------------------------------------
 * Requests
 * -------------------------------------------------------------------------------------------- */

export const tokenRequestSchema = z.strictObject({ call_id: uuid.optional() });
export type TokenRequest = z.infer<typeof tokenRequestSchema>;

export const TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
/** A well-formed confirm id or tap nonce (32 random bytes, base64url: 43 characters). */
export const CONFIRM_ID_RE = /^[A-Za-z0-9_-]{22,64}$/;

/**
 * The most the relay sends of what was heard. A read-back is at most `READBACK_MAX` (1000)
 * characters; spoken, its numbers become words, and a preamble or a telling that was broken off may
 * come before it.
 */
export const READBACK_HEARD_MAX = 4000;
/** The most of the owner's answer it sends; a longer one is no answer. */
export const USER_TURN_MAX = 2000;

export const toolRequestSchema = z.strictObject({
  call_id: uuid,
  tool: z.string().regex(TOOL_NAME_RE),
  args: z
    .record(z.string(), z.unknown())
    .refine(
      (value) => new TextEncoder().encode(JSON.stringify(value)).byteLength <= TOOL_ARGS_MAX,
      {
        message: "args over 16 KB",
      },
    ),
  fc_id: z.string().min(1).max(128).optional(),
  // Any short string: a malformed id is the tool-level refusal `confirm_invalid` (§11.2 table),
  // not an envelope error, so the model hears «Confirmação inválida».
  confirm_id: z.string().min(1).max(128).optional(),
  user_turn: z.string().max(USER_TURN_MAX).optional(),
  ui_nonce: z.string().regex(CONFIRM_ID_RE).optional(),
  // ADR-0029 D4: the "sim" is bound to what was spoken.
  /** The model's output transcription between the confirm's delivery and its turnComplete. */
  readback_heard: z.string().max(READBACK_HEARD_MAX).optional(),
  /** The relay had to cut `readback_heard`: it then proves nothing. */
  readback_cut: z.boolean().optional(),
  /** The relay's monotonic turn counter: on the read-back call and on the answer. */
  user_turn_seq: z.number().int().min(0).max(1_000_000_000).optional(),
});
export type ToolRequest = z.infer<typeof toolRequestSchema>;

export const TURN_TEXT_MAX = 4000;
/** Not strict: a tag the browser adds (`handoff_id`, `redacted`) is dropped, never trusted (§11.4). */
export const turnSchema = z.object({
  seq: z.number().int().min(0).max(100_000),
  role: z.enum(["user", "atlas"]),
  text: z.string().min(1).max(TURN_TEXT_MAX),
  at: z.string().min(1).max(64),
});
export type Turn = z.infer<typeof turnSchema>;

export const transcriptRequestSchema = z.strictObject({
  call_id: uuid,
  client_now: isoDateTime,
  turns: z.array(turnSchema).min(1).max(200),
});
export type TranscriptRequest = z.infer<typeof transcriptRequestSchema>;

export const END_REASONS = [
  "hangup",
  "call_limit",
  "day_limit",
  "tab_closed",
  "connection_lost",
  "error",
] as const;

export const callEndRequestSchema = z.strictObject({
  call_id: uuid,
  client_now: isoDateTime,
  end_reason: z.enum(END_REASONS),
  usage: z
    .strictObject({
      input_tokens: z.number().int().min(0).max(1e10),
      output_tokens: z.number().int().min(0).max(1e10),
    })
    .optional(),
  turns: z.array(turnSchema).max(50).optional(),
  delivered_handoffs: z.array(uuid).max(50).optional(),
});
export type CallEnd = z.infer<typeof callEndRequestSchema>;

/* ----------------------------------------------------------------------------------------------
 * Responses
 * -------------------------------------------------------------------------------------------- */

export interface CallLimits {
  readonly call_minutes: number;
  readonly day_minutes: number;
  readonly month_eur: number;
  readonly call_ends_at: string;
  readonly day_seconds_left: number;
  readonly month_eur_left: number;
}

export interface CallToken {
  readonly call_id: string;
  readonly created: boolean;
  readonly token: string;
  readonly new_session_expires_at: string;
  readonly expires_at: string;
  readonly model: typeof CALL_MODEL;
  readonly limits: CallLimits;
}

export const TOOL_REFUSALS = {
  tool_unknown: tr("I don't have that tool."),
  args_invalid: tr("Details are missing or wrong. Ask {owner} again."),
  confirm_required: tr("This needs confirmation. Read the request to {owner} first."),
  confirm_invalid: tr("Invalid confirmation. Read the request again."),
  confirm_used: tr("That confirmation was already used. Read the request again."),
  confirm_expired: tr("The confirmation expired. Read the request again."),
  confirm_mismatch: tr("The request changed after confirmation. Read it again."),
  no_user_turn: tr("{Owner} has not answered yet. Wait for a yes."),
  not_affirmed: tr("{Owner} did not say yes. I won't do anything."),
  tap_required: tr("To decide, {owner} has to tap Confirm."),
  readback_mismatch: tr("I did not read the request as written. Read it again, word for word."),
  stale_turn: tr("That answer did not come after the request. Read the request again."),
  ui_nonce_invalid: tr("Invalid confirmation. Read the request again."),
  call_ended: tr("The call ended."),
  not_found: tr("I couldn't find that."),
  conflict: tr("That has changed in the meantime."),
  forbidden: tr("That is not allowed."),
  rate_limited: tr("Too many requests in a row. Wait a moment."),
  atlas_offline: tr("Atlas is not available right now."),
  failed: tr("I couldn't do that."),
} as const;
export type ToolRefusal = keyof typeof TOOL_REFUSALS;

export const HANDOFF_SAY = tr("I'll check that and tell you shortly.");

export type ToolResponse = { readonly tool: string; readonly fc_id?: string } & (
  | { readonly outcome: "result"; readonly result: unknown }
  | {
      readonly outcome: "confirm";
      readonly readback: string;
      readonly confirm_id: string;
      readonly expires_at: string;
      /** Decisions only. The call view keeps it; the relay never gives it to the model. */
      readonly ui_nonce?: string;
      readonly tap_required?: boolean;
      /** Tap-only Hermes commands: the exact command, shown preformatted on the confirm panel. */
      readonly command?: string;
    }
  | {
      readonly outcome: "handoff";
      readonly handoff_id: string;
      readonly status: "running";
      readonly say: typeof HANDOFF_SAY;
    }
  | {
      readonly outcome: "refused";
      readonly code: ToolRefusal;
      readonly message: string;
      /**
       * Additive: only on a `conflict` the model can act on (a contact that already
       * exists, a phone someone else has): the reason and the other person's id, so Atlas can
       * offer the existing contact instead of creating a second one.
       */
      readonly details?: { readonly reason: string; readonly contact_id?: string };
    }
);

export type HandoffStatus =
  "running" | "done" | "failed" | "lost" | "denied_after_hangup" | "stopped";
export type HandoffError =
  | "atlas_offline"
  | "atlas_misconfigured"
  | "timeout"
  | "run_failed"
  | "stream_ended"
  | "kill_switch";

export interface CallHandoff {
  readonly id: string;
  readonly call_id: string;
  readonly kind: "ler_correio" | "perguntar";
  readonly status: HandoffStatus;
  readonly started_at: string;
  readonly finished_at: string | null;
  readonly result: string | null;
  readonly error: HandoffError | null;
  readonly prompt: {
    readonly command: string;
    readonly description: string;
    readonly choices: ["once", "deny"];
  } | null;
}

export interface CallSummary {
  readonly id: string;
  readonly started_at: string;
  readonly ended_at: string;
  readonly seconds: number;
  readonly cost_eur: number;
  readonly cost_estimated: boolean;
  readonly end_reason: string;
}

/* ----------------------------------------------------------------------------------------------
 * Envelope errors (§11.5)
 * -------------------------------------------------------------------------------------------- */

export const CALL_ERROR_MESSAGES = {
  unauthenticated: tr("Session expired. Sign in again."),
  otp_required: tr("Confirm the access code again."),
  forbidden: tr("No access."),
  validation_failed: tr("Invalid request."),
  payload_too_large: tr("Request too large."),
  not_found: tr("Call not found."),
  call_active: tr("A call is already open."),
  call_ended: tr("The call already ended."),
  call_limit: tr("You reached the call limit."),
  rate_limited: tr("Too many requests. Wait a moment."),
  voice_misconfigured: tr("Voice is misconfigured."),
  voice_rejected: tr("Google rejected the voice request."),
  voice_offline: tr("Voice unavailable. Try again later."),
  internal_error: tr("Internal error."),
} as const;
export type CallErrorCode = keyof typeof CALL_ERROR_MESSAGES;

export type CallLimitKind = "call" | "day" | "month";

/** §11.5: the `call_limit` sentence names the limit (N = the env value). */
export function callLimitMessage(kind: CallLimitKind, value: number): string {
  if (kind === "call") return tr("You reached the {value} minute limit for this call.", { value });
  if (kind === "day") return tr("You already used today's {value} minutes of calls.", { value });
  return tr("You reached this month's €{value} limit for calls.", { value });
}
