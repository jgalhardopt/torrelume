/**
 * `POST /api/cron/calendar-remind`: the Telegram reminders of ADR-0023 D4.
 *
 * Called every minute by `torrelume-calendar-remind.timer` on the server, with `X-Cron-Secret:
 * $CRON_SECRET` (same pattern as `/api/cron/archive` and `/api/cron/gateway-reconcile`: constant-
 * time compare, a missing secret is 500, a wrong one 401, never logged).
 *
 * For each due reminder (`dueReminders`: scheduled, `remind_at <= now`, `reminded_at is null`):
 *   - event already over → marked reminded **without** sending (`expired`), so a timer that was
 *     down does not page the owner about the past, and old rows leave the queue instead of starving
 *     newer ones behind the batch limit;
 *   - otherwise one Telegram message from Atlas's bot (`TELEGRAM_BOT_TOKEN`) to the owner
 *     (`TELEGRAM_ADMIN_CHAT_ID`), plain text, the lead time computed from *now* (a late run
 *     never says "In 30 min" about something five minutes away); marked reminded **only
 *     after** the send succeeded (`markReminded`, guarded by `remind_at` so a reminder moved
 *     meanwhile still fires). A failed send is left for the next minute and logged at `warn`
 *     (error-level lines are forwarded to n8n; one per minute would be noise).
 *
 * Without a bot token or a chat id nothing is looked up, sent or stamped (`notConfigured`), and the
 * run says so once: setting them up later still delivers the reminders of events not over yet.
 *
 * One run at a time: a call that arrives while a run is still sending answers all zeros and sends
 * nothing, so the unstamped rows of the running batch are never sent twice.
 *
 * Quiet hours do not apply: the owner chose the reminder time himself. The body is counts only.
 */
import { tr } from "@/i18n/calendar";
import { timeZone } from "@/i18n/config";
import { requireWebhookSecret } from "@/lib/auth/api-keys";
import { ApiError, toApiError } from "@/lib/auth/errors";
import type { ErrorEnvelope } from "@/lib/contracts/common";
import { recordBeat, runnerState } from "@/lib/cron/heartbeat";
import { log } from "@/lib/log";
import { sendTelegramMessage, type FetchLike } from "@/lib/telegram/client";

import type { CalendarEventRow } from "./mail";
import { dueReminders, markReminded, type CalendarDeps } from "./service";
import { addDays, eventOverAt, localDate, localTime } from "./time";
import { dayInMessage } from "./view";

export const CRON_SECRET_HEADER = "X-Cron-Secret";

export interface CalendarRemindDeps {
  readonly cronSecret: string | undefined;
  /** Built lazily, after the secret check, so an unauthenticated call builds no client. */
  readonly calendar: () => Partial<CalendarDeps>;
  readonly telegram: {
    readonly botToken: string | undefined;
    readonly chatId: string | undefined;
    readonly fetch?: FetchLike;
  };
  readonly now: () => Date;
  /**
   * One run at a time (torrelume is one Node process). Defaults to this module's own lock; a test
   * passes its own. See `handleCalendarRemindCron`.
   */
  readonly lock?: RemindRunLock;
}

export interface RemindRunLock {
  running: boolean;
}

const processLock: RemindRunLock = { running: false };

export interface CalendarRemindCounts {
  due: number;
  sent: number;
  failed: number;
  expired: number;
  /** No bot token or chat id: nothing was looked at. */
  notConfigured?: true;
}

export interface CalendarRemindOutcome {
  readonly status: number;
  readonly body: CalendarRemindCounts | ErrorEnvelope;
  readonly log: {
    route: "cron.calendar-remind";
    status: number;
    error: string | null;
    /** True when this call found another run still going and did nothing. */
    busy?: boolean;
  } & Partial<CalendarRemindCounts>;
}

/**
 * What the event form says beside a chosen reminder while this server would never send it: Telegram is
 * not set up, or nothing calls the route. Null when reminders go out.
 */
export async function reminderWarning(
  db: CalendarDeps["db"],
  now: Date,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string | null> {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_ADMIN_CHAT_ID) {
    return tr("Reminders go out on Telegram, which is not set up on this server: none is sent.");
  }
  const state = await runnerState(db, "calendar-remind", now);
  return state.running
    ? null
    : tr(
        "Reminders are not being sent: nothing on this server runs the reminder job (/api/cron/calendar-remind, every minute).",
      );
}

/** When the event is over: timed → `ends_at`; all-day → local midnight after the last day. */
export function eventEnd(event: Pick<CalendarEventRow, "ends_at" | "all_day" | "timezone">): Date {
  return eventOverAt(event);
}

function leadPhrase(minutes: number): string {
  if (minutes < 60) return tr("In {minutes} min", { minutes });
  if (minutes >= 48 * 60) return tr("In {value} days", { value: Math.round(minutes / 1440) });
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? tr("In {h} h", { h }) : tr("In {h} h {m} min", { h, m });
}

/**
 * The message the owner reads, e.g. `⏰ In 30 min: Dentist at 15:00 (Lumeira)`. Times are his wall clock
 * (`APP_TIMEZONE`). Over a day away the date is named; an all-day event says which day, and that day
 * is the event's own date, in the zone it was made in: 10 December in Tokyo is 10 December here too.
 */
export function reminderText(
  event: Pick<CalendarEventRow, "title" | "starts_at" | "all_day" | "location" | "timezone">,
  now: Date,
): string {
  const start = new Date(event.starts_at);
  const where = event.location ? ` (${event.location})` : "";
  const zone = timeZone();
  const today = localDate(now, zone);
  if (event.all_day) {
    const day = localDate(start, event.timezone || zone);
    const when =
      day <= today
        ? tr("Today")
        : day === addDays(today, 1)
          ? tr("Tomorrow")
          : tr("On {date}", { date: dayInMessage(day) });
    return tr("⏰ {when}: {title} (all day){where}", { when, title: event.title, where });
  }
  const at = localTime(start, zone);
  const minutes = Math.round((start.getTime() - now.getTime()) / 60_000);
  if (minutes <= 0)
    return tr("⏰ Now: {title}, started at {at}{where}", { title: event.title, at, where });
  const day = localDate(start, zone);
  const on =
    day === today
      ? ""
      : day === addDays(today, 1)
        ? tr(" tomorrow")
        : tr(" on {date}", { date: dayInMessage(day) });
  return tr("⏰ {minutes}: {title} at {at}{on}{where}", {
    minutes: leadPhrase(minutes),
    title: event.title,
    at,
    on,
    where,
  });
}

export async function handleCalendarRemindCron(
  deps: CalendarRemindDeps,
  request: Request,
): Promise<CalendarRemindOutcome> {
  try {
    if (!deps.cronSecret) throw ApiError.internal("CRON_SECRET is not configured");
    requireWebhookSecret(request.headers.get(CRON_SECRET_HEADER), deps.cronSecret);
  } catch (error) {
    const apiError = toApiError(error);
    return {
      status: apiError.status,
      body: apiError.toEnvelope(),
      log: { route: "cron.calendar-remind", status: apiError.status, error: apiError.code },
    };
  }

  const { db } = deps.calendar();
  if (db) await recordBeat(db, "calendar-remind", deps.now());

  // A reminder is stamped only after Telegram took it, so two runs over the same unstamped rows
  // would both send. The timer never starts a run while its unit is active, but the unit gives up
  // on the request after 40 s while the route keeps going (up to 50 sends × a 5 s Telegram
  // timeout), so the next minute's call can arrive mid-run: it answers zeros and sends nothing.
  const lock = deps.lock ?? processLock;
  if (lock.running) {
    const counts: CalendarRemindCounts = { due: 0, sent: 0, failed: 0, expired: 0 };
    return {
      status: 200,
      body: counts,
      log: { route: "cron.calendar-remind", status: 200, error: null, busy: true, ...counts },
    };
  }
  lock.running = true;
  try {
    return await runReminders(deps);
  } finally {
    lock.running = false;
  }
}

async function runReminders(deps: CalendarRemindDeps): Promise<CalendarRemindOutcome> {
  if (!deps.telegram.botToken || !deps.telegram.chatId) {
    const counts: CalendarRemindCounts = {
      due: 0,
      sent: 0,
      failed: 0,
      expired: 0,
      notConfigured: true,
    };
    return {
      status: 200,
      body: counts,
      log: { route: "cron.calendar-remind", status: 200, error: null, ...counts },
    };
  }
  const now = deps.now();
  const calendar = { ...deps.calendar(), now: () => now };
  const due = await dueReminders(now, calendar);
  if (!due.ok) {
    log("error", "calendar.remind_query_failed", { error: due.error.message });
    const apiError = ApiError.internal();
    return {
      status: 500,
      body: apiError.toEnvelope(),
      log: { route: "cron.calendar-remind", status: 500, error: "db_error" },
    };
  }

  const counts: CalendarRemindCounts = { due: due.events.length, sent: 0, failed: 0, expired: 0 };
  for (const event of due.events) {
    const guard = event.remind_at === null ? {} : { remindAt: event.remind_at };
    if (eventEnd(event) <= now) {
      const marked = await markReminded(event.id, guard, calendar);
      if (marked.ok) counts.expired += 1;
      else counts.failed += 1;
      continue;
    }
    const sent = await sendTelegramMessage(
      { chatId: deps.telegram.chatId ?? "", text: reminderText(event, now) },
      {
        botToken: deps.telegram.botToken,
        ...(deps.telegram.fetch === undefined ? {} : { fetch: deps.telegram.fetch }),
      },
    );
    if (!sent.ok) {
      counts.failed += 1;
      log("warn", "calendar.remind_send_failed", { event_id: event.id, error: sent.error ?? "?" });
      continue;
    }
    const marked = await markReminded(event.id, guard, calendar);
    if (!marked.ok) {
      // Sent but not stamped: the next run may send it once more. Rare (a database hiccup).
      log("warn", "calendar.remind_mark_failed", {
        event_id: event.id,
        error: marked.error.message,
      });
    }
    counts.sent += 1;
  }

  return {
    status: 200,
    body: counts,
    log: { route: "cron.calendar-remind", status: 200, error: null, ...counts },
  };
}
