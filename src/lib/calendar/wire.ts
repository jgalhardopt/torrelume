/**
 * The calendar on the wire (docs/02 §4 addendum "Calendar", §7 calendar tools).
 * The service speaks TypeScript (`messageId`); the Agent API and the MCP tools answer snake_case.
 * Pure: no database, no mailer, safe to import from tests and route handlers alike.
 */
import type { ItipMethod } from "./ics";
import type { CalendarEventRow, InviteSendResult } from "./mail";

export type InviteJson =
  | { ok: true; method: ItipMethod; message_id: string }
  | { ok: false; method: ItipMethod; error: string };

/** `InviteSendResult` → the snake_case `invite` object (null when nothing was mailed). */
export function inviteJson(invite: InviteSendResult | null): InviteJson | null {
  if (invite === null) return null;
  return invite.ok
    ? { ok: true, method: invite.method, message_id: invite.messageId }
    : { ok: false, method: invite.method, error: invite.error };
}

/** The `CalendarEvent` of docs/02: the row's own columns, already snake_case. */
export type CalendarEventJson = CalendarEventRow;
