/**
 * ADR-0028 D4 — wall-clock helpers for "Agendar envio" and "Agendados", in the instance's zone. Pure.
 */
import { timeZone } from "@/i18n/config";
import { addDays, localDate } from "@/lib/calendar/time";

/** The first suggestion: tomorrow at 09:00. */
export function defaultWhen(now = new Date()): { date: string; time: string } {
  return { date: addDays(localDate(now, timeZone()), 1), time: "09:00" };
}
