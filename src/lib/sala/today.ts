import "server-only";

/**
 * The Control room's "Today" block: today's agenda, the same day window and rules as Atlas's
 * briefing (`buildAgendaToday`: cancelled left out, all-day first, then by start). One read through
 * the calendar service; a failed read is the block's error state, never an empty day. The unread
 * mail line of the block is read in the browser (`useMailUnread`).
 *
 * The calendar service reads with the service role, so the admin is checked here: the layout's
 * redirect does not stop the page under it from rendering into the same response.
 */
import {
  buildAgendaToday,
  lisbonDayWindow,
  type AgendaTodaySection,
} from "@/lib/calendar/briefing";
import { listEvents } from "@/lib/calendar/service";
import { getAdminUser } from "@/lib/supabase/session";

import type { BlockResult } from "./queries";

export type EventLister = typeof listEvents;

export async function loadToday(
  now: Date,
  list: EventLister = listEvents,
): Promise<BlockResult<AgendaTodaySection>> {
  const day = lisbonDayWindow(now);
  try {
    if ((await getAdminUser()) === null) return { ok: false };
    const result = await list({ from: day.from.toISOString(), to: day.to.toISOString() });
    if (!result.ok) {
      console.error(
        "torrelume control room: today's agenda",
        result.error.code,
        result.error.message,
      );
      return { ok: false };
    }
    return { ok: true, data: buildAgendaToday(result.events, day.date) };
  } catch (error) {
    console.error("torrelume control room: today's agenda", error);
    return { ok: false };
  }
}
