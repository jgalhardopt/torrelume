/**
 * The browser-facing contract of `/api/atlas/*` (docs/02 §10, ADR-0025).
 *
 * Client-safe (no `server-only`, no env): the `/atlas` UI imports the event and DTO types, the
 * request schemas and `decodeChatEvent` from here; the route handlers use the same definitions, so
 * both sides cannot drift.
 */
import { tr } from "@/i18n/atlas";
import { z } from "zod";

import type { SSEMessage } from "./sse";

/* ----------------------------------------------------------------------------------------------
 * Ids and titles
 * -------------------------------------------------------------------------------------------- */

/** Hermes ids look like `api_1700000001_a1b2c3d4`. No slashes, no spaces, no percent signs. */
export const ATLAS_ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

/** True for a session, run or request id that is safe to put in an upstream path segment. */
export function isAtlasId(value: unknown): value is string {
  return typeof value === "string" && ATLAS_ID_RE.test(value) && !/^\.+$/.test(value);
}

export const atlasIdSchema = z.string().refine(isAtlasId, { message: "invalid id" });

/** Every session torrelume creates carries this title prefix (Hermes rewrites `source` to `api_server`). */
export const TORRELUME_TITLE_PREFIX = "torrelume · ";
/** The `source` Hermes stores for sessions created through its API. */
export const TORRELUME_SESSION_SOURCE = "api_server";

export const MESSAGE_MAX = 8000;
export const TITLE_MAX = 120;

/* ----------------------------------------------------------------------------------------------
 * DTOs
 * -------------------------------------------------------------------------------------------- */

export interface AtlasSession {
  readonly id: string;
  /** The title without the `torrelume · ` prefix. */
  readonly title: string;
  readonly created_at: string | null;
  readonly updated_at: string | null;
  readonly message_count: number | null;
}

export interface AtlasMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly content: string;
  readonly created_at: string | null;
}

export interface AtlasSessionPage {
  readonly sessions: AtlasSession[];
  readonly has_more: boolean;
  readonly next_offset: number | null;
}

export interface AtlasMessagePage {
  readonly messages: AtlasMessage[];
  readonly has_more: boolean;
  readonly next_offset: number | null;
}

/* ----------------------------------------------------------------------------------------------
 * Request bodies
 * -------------------------------------------------------------------------------------------- */

export const chatRequestSchema = z.object({
  session_id: atlasIdSchema.optional(),
  message: z.string().trim().min(1).max(MESSAGE_MAX),
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;

export const APPROVAL_CHOICES = ["once", "deny"] as const;
export type ApprovalChoice = (typeof APPROVAL_CHOICES)[number];

/**
 * Why an approval offers only "Deny": the command came without its text, is too long to show whole,
 * or holds characters that do not show (control, bidirectional, zero-width).
 */
export const WITHHELD_REASONS = ["missing", "clipped", "hidden_characters"] as const;
export type WithheldReason = (typeof WITHHELD_REASONS)[number];

export const approvalRequestSchema = z.object({
  choice: z.enum(APPROVAL_CHOICES),
  request_id: atlasIdSchema.optional(),
});
export type ApprovalRequest = z.infer<typeof approvalRequestSchema>;

export const renameRequestSchema = z.object({
  title: z.string().trim().min(1).max(TITLE_MAX),
});
export type RenameRequest = z.infer<typeof renameRequestSchema>;

/* ----------------------------------------------------------------------------------------------
 * Errors (fixed sentences; Hermes' own text never reaches the browser)
 * -------------------------------------------------------------------------------------------- */

export const ATLAS_ERROR_MESSAGES = {
  unauthenticated: tr("Session expired. Sign in again."),
  otp_required: tr("Confirm the access code again."),
  forbidden: tr("No access."),
  validation_failed: tr("Invalid request."),
  payload_too_large: tr("Message too large."),
  rate_limited: tr("Too many messages. Wait a moment."),
  not_found: tr("Conversation not found."),
  atlas_misconfigured: tr("Atlas misconfigured."),
  atlas_rejected: tr("Atlas refused the request."),
  atlas_offline: "Atlas offline.",
  internal_error: tr("Internal error."),
  // Stream-only codes (SSE `error` event).
  run_failed: tr("Atlas could not complete the request."),
  atlas_error: tr("Atlas ran into an error."),
  timeout: tr("Atlas took too long. I stopped the request."),
  stream_ended: tr("The connection to Atlas dropped midway."),
} as const;

export type AtlasErrorCode = keyof typeof ATLAS_ERROR_MESSAGES;
export type AtlasStreamErrorCode = Extract<
  AtlasErrorCode,
  "run_failed" | "atlas_error" | "atlas_offline" | "timeout" | "stream_ended"
>;

/** JSON error body of every non-stream failure (docs/02 error shape). */
export interface AtlasErrorBody {
  readonly error: {
    readonly code: AtlasErrorCode;
    readonly message: string;
    readonly details?: unknown;
  };
}

/* ----------------------------------------------------------------------------------------------
 * Chat stream events (what `/api/atlas/chat` emits)
 * -------------------------------------------------------------------------------------------- */

export type AtlasToolStatus = "started" | "completed" | "failed";

export type AtlasChatEvent =
  | {
      readonly type: "session";
      readonly id: string;
      /** The new session's title (prefix removed); `null` when continuing an existing one. */
      readonly title: string | null;
      readonly created: boolean;
    }
  | { readonly type: "run"; readonly run_id: string }
  | { readonly type: "delta"; readonly text: string; readonly message_id?: string }
  | {
      readonly type: "tool";
      readonly name: string;
      readonly status: AtlasToolStatus;
      readonly id?: string;
    }
  | {
      readonly type: "approval";
      readonly run_id: string;
      readonly request_id?: string;
      readonly command: string;
      readonly description: string;
      readonly choices: ApprovalChoice[];
      readonly withheld?: WithheldReason;
    }
  | { readonly type: "done"; readonly status: "completed" | "cancelled" }
  | { readonly type: "error"; readonly code: AtlasStreamErrorCode; readonly message: string };

export type AtlasChatEventType = AtlasChatEvent["type"];

export const CHAT_EVENT_TYPES: readonly AtlasChatEventType[] = [
  "session",
  "run",
  "delta",
  "tool",
  "approval",
  "done",
  "error",
];

const chatEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("session"),
    id: z.string(),
    title: z.string().nullable(),
    created: z.boolean(),
  }),
  z.object({ type: z.literal("run"), run_id: z.string() }),
  z.object({ type: z.literal("delta"), text: z.string(), message_id: z.string().optional() }),
  z.object({
    type: z.literal("tool"),
    name: z.string(),
    status: z.enum(["started", "completed", "failed"]),
    id: z.string().optional(),
  }),
  z.object({
    type: z.literal("approval"),
    run_id: z.string(),
    request_id: z.string().optional(),
    command: z.string(),
    description: z.string(),
    choices: z.array(z.enum(APPROVAL_CHOICES)),
    withheld: z.enum(WITHHELD_REASONS).optional(),
  }),
  z.object({ type: z.literal("done"), status: z.enum(["completed", "cancelled"]) }),
  z.object({
    type: z.literal("error"),
    code: z.enum(["run_failed", "atlas_error", "atlas_offline", "timeout", "stream_ended"]),
    message: z.string(),
  }),
]);

/**
 * Browser side: one parsed SSE frame of `/api/atlas/chat` → a typed event, or `null` for anything
 * it does not recognise (so a newer server never breaks an open tab).
 */
export function decodeChatEvent(message: SSEMessage): AtlasChatEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(message.data);
  } catch {
    return null;
  }
  const parsed = chatEventSchema.safeParse(json);
  if (!parsed.success || parsed.data.type !== message.event) return null;
  return parsed.data as AtlasChatEvent;
}

/** True for the frame that ends a chat stream. */
export function isTerminalChatEvent(event: AtlasChatEvent): boolean {
  return event.type === "done" || event.type === "error";
}
