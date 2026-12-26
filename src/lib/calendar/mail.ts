import { tr } from "@/i18n/calendar";
import { timeZone } from "@/i18n/config";
import "server-only";

import { createTransport } from "nodemailer";

import type { Tables } from "@/lib/db/types";
import { log } from "@/lib/log";

import { calendarMailConfig, type CalendarMailConfig } from "./env";
import { buildInvite, type ItipMethod } from "./ics";
import { localDate, localTime } from "./time";
import { fullDate } from "./view";

/**
 * Sends one iTIP invitation (ADR-0023 D1, D3) from `CALENDAR_FROM` to
 * `CALENDAR_INVITE_TO` over the `CALENDAR_SMTP_*` server.
 *
 * The message is multipart: a text/plain summary in the instance's language, the event as the
 * `text/calendar; method=REQUEST|CANCEL` alternative Gmail reads, and the same event as an
 * `invite.ics` attachment. Nodemailer's `icalEvent` makes both calendar parts, so no second
 * attachment is added here.
 *
 * Never throws and never logs or returns the password: every outcome is an `InviteSendResult`.
 * No retry here; `service.resendInvite` is the manual one.
 */

export type CalendarEventRow = Tables<"calendar_events">;

export type InviteSendResult =
  | { ok: true; method: ItipMethod; messageId: string }
  | { ok: false; method: ItipMethod; error: string };

/** The part of a Nodemailer transport this module uses (a test passes a fake). */
export interface InviteTransport {
  sendMail(message: InviteMessage): Promise<{ messageId?: string }>;
}

export interface InviteMessage {
  from: { name: string; address: string } | string;
  to: { name: string; address: string } | string;
  subject: string;
  text: string;
  icalEvent: { method: ItipMethod; filename: string; content: string };
}

export interface SendInviteOptions {
  env?: Record<string, string | undefined>;
  now?: Date;
  /** Builds the transport; defaults to Nodemailer SMTP from the config. */
  transport?: (config: CalendarMailConfig) => InviteTransport;
}

/** Timeouts for connect, greeting and an idle socket. A stuck SMTP server fails the invite in ~15 s. */
export const SMTP_TIMEOUT_MS = 15_000;
const MAX_ERROR = 500;

export function smtpTransportOptions(config: CalendarMailConfig) {
  return {
    host: config.host,
    port: config.port,
    secure: config.secure,
    requireTLS: !config.secure,
    auth: { user: config.user, pass: config.pass },
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_TIMEOUT_MS,
  };
}

function defaultTransport(config: CalendarMailConfig): InviteTransport {
  return createTransport(smtpTransportOptions(config)) as unknown as InviteTransport;
}

/** The torrelume page the invite links back to: the task, else the project, else the agenda. */
export function eventUrl(
  event: Pick<CalendarEventRow, "project_id" | "task_id">,
  env: Record<string, string | undefined> = process.env,
): string | null {
  const site = env.NEXT_PUBLIC_SITE_URL?.trim().replace(/\/+$/, "");
  if (!site || !/^https?:\/\/[^\s]+$/.test(site)) return null;
  if (event.project_id && event.task_id)
    return `${site}/?project=${event.project_id}&task=${event.task_id}`;
  if (event.project_id) return `${site}/?project=${event.project_id}`;
  return `${site}/calendario`;
}

/** Minutes between the reminder and the start, when the reminder is before the start. */
export function remindMinutesBefore(
  event: Pick<CalendarEventRow, "remind_at" | "starts_at">,
): number | null {
  if (!event.remind_at) return null;
  const diff = new Date(event.starts_at).getTime() - new Date(event.remind_at).getTime();
  return diff >= 0 ? Math.round(diff / 60_000) : null;
}

/** "Thursday, 10 December 2026, 10:00–11:00" in the event's zone, named unless it is the instance's. */
export function describeWhen(
  event: Pick<CalendarEventRow, "starts_at" | "ends_at" | "all_day" | "timezone">,
): string {
  const tz = event.timezone;
  const start = new Date(event.starts_at);
  const end = new Date(event.ends_at);
  if (event.all_day) {
    const first = localDate(start, tz);
    const last = localDate(end, tz);
    return last > first
      ? tr("from {first} to {last} (all day)", { first: fullDate(first), last: fullDate(last) })
      : tr("{first} (all day)", { first: fullDate(first) });
  }
  const from = { day: localDate(start, tz), time: localTime(start, tz) };
  const to = { day: localDate(end, tz), time: localTime(end, tz) };
  const zone = tz === timeZone() ? "" : ` (${tz})`;
  return from.day === to.day
    ? `${fullDate(from.day)}, ${from.time}–${to.time}${zone}`
    : `${fullDate(from.day)}, ${from.time} – ${fullDate(to.day)}, ${to.time}${zone}`;
}

/** Subject and text body. Exported for tests and the UI preview. */
export function inviteText(
  event: CalendarEventRow,
  method: ItipMethod,
  url: string | null,
): { subject: string; text: string } {
  const title = event.title.replace(/[\r\n]+/g, " ").trim();
  const when = describeWhen(event);
  if (method === "CANCEL") {
    return {
      subject: tr("Canceled: {title}", { title }),
      text: [
        tr("This event was canceled in {app}."),
        ``,
        title,
        tr("Was: {when}", { when }),
        ...(url ? [``, url] : []),
      ].join("\n"),
    };
  }
  const lines = [
    event.sequence > 0 ? tr("Event updated in {app}.") : tr("New event in {app}."),
    ``,
    title,
    tr("When: {when}", { when }),
    ...(event.location ? [tr("Where: {location}", { location: event.location })] : []),
    ...(event.description_md ? [``, event.description_md.trim()] : []),
    ...(url ? [``, tr("In {app}: {url}", { url })] : []),
    ``,
    tr(
      "Accept the invite to add it to your calendar. Changes made there do not come back to {app}.",
    ),
  ];
  return { subject: tr("Invite: {title}", { title }), text: lines.join("\n") };
}

/** The ICS for this row (also used by the UI's "descarregar .ics", if it wants one). */
export function inviteIcs(
  event: CalendarEventRow,
  method: ItipMethod,
  config: Pick<CalendarMailConfig, "from" | "inviteTo">,
  now: Date,
  url: string | null,
): string {
  return buildInvite({
    method,
    uid: event.uid,
    sequence: event.sequence,
    title: event.title,
    descriptionText: event.description_md,
    url,
    location: event.location,
    startsAt: event.starts_at,
    endsAt: event.ends_at,
    allDay: event.all_day,
    timezone: event.timezone,
    organizer: { email: config.from.email, name: config.from.name },
    attendee: { email: config.inviteTo.email, name: config.inviteTo.name },
    dtstamp: now,
    remindMinutesBefore: remindMinutesBefore(event),
  });
}

/** The whole message, transport-independent. */
export function composeInvite(
  event: CalendarEventRow,
  method: ItipMethod,
  config: CalendarMailConfig,
  now: Date,
  env: Record<string, string | undefined> = process.env,
): InviteMessage {
  const url = eventUrl(event, env);
  const { subject, text } = inviteText(event, method, url);
  const address = (a: CalendarMailConfig["from"]) =>
    a.name ? { name: a.name, address: a.email } : a.email;
  return {
    from: address(config.from),
    to: address(config.inviteTo),
    subject,
    text,
    icalEvent: {
      method,
      filename: "invite.ics",
      content: inviteIcs(event, method, config, now, url),
    },
  };
}

/** An SMTP error as one short line, the password scrubbed even if a server echoed it. */
export function describeSendError(error: unknown, secret?: string): string {
  const code =
    error && typeof error === "object" && "code" in error && typeof error.code === "string"
      ? `${error.code}: `
      : "";
  let message = error instanceof Error ? error.message : String(error);
  if (secret && secret.length >= 4) message = message.split(secret).join("***");
  const line = `${code}${message}`.replace(/\s+/g, " ").trim() || tr("unknown error");
  return line.length > MAX_ERROR ? `${line.slice(0, MAX_ERROR - 1)}…` : line;
}

export async function sendInvite(
  event: CalendarEventRow,
  method: ItipMethod,
  options: SendInviteOptions = {},
): Promise<InviteSendResult> {
  const env = options.env ?? process.env;
  const cfg = calendarMailConfig(env);
  if (!cfg.ok) {
    log("warn", "calendar.invite", {
      event_id: event.id,
      method,
      outcome: "not_configured",
      error: cfg.error,
    });
    return { ok: false, method, error: cfg.error };
  }
  const config = cfg.config;
  try {
    const message = composeInvite(event, method, config, options.now ?? new Date(), env);
    const transport = (options.transport ?? defaultTransport)(config);
    const info = await transport.sendMail(message);
    const messageId = typeof info?.messageId === "string" ? info.messageId : "";
    log("info", "calendar.invite", {
      event_id: event.id,
      method,
      sequence: event.sequence,
      outcome: "sent",
    });
    return { ok: true, method, messageId };
  } catch (error) {
    const detail = describeSendError(error, config.pass);
    log("warn", "calendar.invite", {
      event_id: event.id,
      method,
      outcome: "failed",
      error: detail,
    });
    return { ok: false, method, error: detail };
  }
}
