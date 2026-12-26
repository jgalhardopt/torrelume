/**
 * The calendar outside Lisbon: zones west and east of UTC, south of the equator, with half-hour
 * offsets, with changes of half an hour, and with days that do not start at midnight.
 */
import { describe, expect, it } from "vitest";

import {
  emptyForm,
  formFromEvent,
  toCreateInput,
  toPatch,
  validateForm,
} from "@/components/calendar/form-model";
import { calendarRow, fakeCalendarDb } from "@/test/calendar-fake-db";
import { asInstance } from "@/test/with-instance";

import { buildAgendaToday, lisbonDayWindow } from "./briefing";
import { describeWhen, inviteText } from "./mail";
import { reminderText } from "./remind";
import { createEvent, listEvents, updateEvent } from "./service";
import { addDays, localDate, localTime, zoneCity, zonedDateTime, zonedMidnight } from "./time";
import {
  agendaDayLabel,
  dayMonth,
  eventSpan,
  monthLabel,
  timeLabel,
  weekColumns,
  weekLabel,
} from "./view";

const iso = (d: Date) => d.toISOString();

describe("a wall clock and its instant", () => {
  it.each([
    ["America/New_York", "2026-03-08", "02:30", "2026-03-08T07:30:00.000Z", "03:30"], // skipped
    ["America/New_York", "2026-11-01", "01:30", "2026-11-01T05:30:00.000Z", "01:30"], // twice: first
    ["America/New_York", "2026-07-01", "09:00", "2026-07-01T13:00:00.000Z", "09:00"],
    ["America/New_York", "2026-12-01", "09:00", "2026-12-01T14:00:00.000Z", "09:00"],
    ["Asia/Kolkata", "2026-12-10", "09:15", "2026-12-10T03:45:00.000Z", "09:15"],
    ["Asia/Kathmandu", "2026-12-10", "00:15", "2026-12-09T18:30:00.000Z", "00:15"],
    ["Australia/Lord_Howe", "2026-10-04", "02:15", "2026-10-03T15:45:00.000Z", "02:45"], // skipped ½ h
    ["Australia/Lord_Howe", "2026-04-05", "01:45", "2026-04-04T14:45:00.000Z", "01:45"], // twice: first
    ["Pacific/Auckland", "2026-09-27", "02:30", "2026-09-26T14:30:00.000Z", "03:30"], // skipped
    ["Pacific/Kiritimati", "2026-12-10", "10:00", "2026-12-09T20:00:00.000Z", "10:00"], // UTC+14
    ["Europe/Lisbon", "2026-03-29", "01:30", "2026-03-29T01:30:00.000Z", "02:30"], // skipped
  ])("%s %s %s", (zone, date, time, instant, shown) => {
    const at = zonedDateTime(date, time, zone);
    expect(iso(at)).toBe(instant);
    expect([localDate(at, zone), localTime(at, zone)]).toEqual([date, shown]);
  });

  it.each([
    ["America/Santiago", "2026-09-06", "01:00"], // the clocks go from 24:00 to 01:00
    ["America/Havana", "2026-03-08", "01:00"],
    ["America/Santiago", "2026-04-05", "00:00"],
    ["America/Havana", "2026-11-01", "00:00"], // midnight comes twice: the first one
    ["Atlantic/Azores", "2026-10-25", "00:00"],
  ])("the day starts on that day: %s %s at %s", (zone, date, time) => {
    const start = zonedMidnight(date, zone);
    expect([localDate(start, zone), localTime(start, zone)]).toEqual([date, time]);
    expect(localDate(new Date(start.getTime() - 60_000), zone)).toBe(addDays(date, -1));
  });

  it("every day of a year starts and ends where the next one does", () => {
    for (const zone of ["America/New_York", "Asia/Kolkata", "America/Santiago", "Africa/Cairo"]) {
      for (let day = "2026-01-01"; day < "2027-01-01"; day = addDays(day, 1)) {
        const start = zonedMidnight(day, zone);
        expect(localDate(start, zone), `${zone} ${day}`).toBe(day);
        expect(localDate(new Date(start.getTime() - 1), zone)).toBe(addDays(day, -1));
      }
    }
  });
});

describe.each([
  // 09:00 on 10 December, and the day 9 July 2026, as instants.
  { zone: "America/New_York", nine: "2026-12-10T14:00:00.000Z", july: "2026-07-09T04:00:00.000Z" },
  { zone: "Asia/Kolkata", nine: "2026-12-10T03:30:00.000Z", july: "2026-07-08T18:30:00.000Z" },
  { zone: "America/Santiago", nine: "2026-12-10T12:00:00.000Z", july: "2026-07-09T04:00:00.000Z" },
])("an install in $zone", ({ zone, nine, july }) => {
  asInstance({ timeZone: zone });

  it("reads the form's times in its own zone, and shows them again unchanged", () => {
    const values = { ...emptyForm("2026-12-10"), title: "Dentist" };
    expect(validateForm(values)).toEqual({});
    const input = toCreateInput(values);
    expect(input).toMatchObject({ starts_at: nine, timezone: zone, all_day: false });
    const row = calendarRow({ ...input, ends_at: input.ends_at } as never);
    expect(formFromEvent(row)).toMatchObject({
      date: "2026-12-10",
      endDate: "2026-12-10",
      startTime: "09:00",
      endTime: "10:00",
    });
    expect(toPatch(row, formFromEvent(row))).toBeNull();
    expect(timeLabel(row, "2026-12-10")).toBe("09:00–10:00");
    expect(eventSpan(row)).toEqual({ first: "2026-12-10", last: "2026-12-10" });
  });

  it("saves an all-day event on its own date, and its invite says no other zone", async () => {
    const rows: never[] = [];
    const deps = {
      db: fakeCalendarDb(rows).db,
      now: () => new Date("2026-07-01T12:00:00Z"),
      send: async (_: unknown, method: "REQUEST" | "CANCEL") =>
        ({ ok: true, method, messageId: "<m@x>" }) as const,
    };
    const made = await createEvent(
      { title: "Holiday", starts_at: "2026-07-09", ends_at: "2026-07-09", all_day: true },
      "owner",
      deps,
    );
    if (!made.ok) throw new Error("not created");
    expect(made.event).toMatchObject({ starts_at: july, timezone: zone });
    expect(eventSpan(made.event)).toEqual({ first: "2026-07-09", last: "2026-07-09" });
    expect(describeWhen(made.event)).not.toContain(zone);
    // A day's list runs from its own midnight to the next.
    const list = await listEvents({ from: "2026-07-09", to: "2026-07-10" }, deps);
    expect(list.ok && list.events.map((e) => e.title)).toEqual(["Holiday"]);
    const before = await listEvents({ from: "2026-07-08", to: "2026-07-09" }, deps);
    expect(before.ok && before.events).toEqual([]);
  });

  it("the reminder and the briefing use its clock and its day", () => {
    const row = calendarRow({
      title: "Dentista",
      starts_at: nine,
      ends_at: new Date(Date.parse(nine) + 3_600_000).toISOString(),
      timezone: zone,
    });
    const at = (minutes: number) => new Date(Date.parse(nine) - minutes * 60_000);
    expect(reminderText(row, at(30))).toBe("⏰ Daqui a 30 min: Dentista às 09:00");
    expect(reminderText(row, at(24 * 60))).toContain("às 09:00 de amanhã");
    const day = lisbonDayWindow(at(8 * 60));
    expect(day.date).toBe("2026-12-10");
    expect(localTime(day.from, zone)).toBe("00:00");
    expect(buildAgendaToday([row], day.date)).toMatchObject({
      timezone: zone,
      events: [{ time_pt: "09:00–10:00" }],
    });
  });
});

describe("an all-day event made in another zone", () => {
  // 10 December, stored as midnight in the zone it was made in.
  const madeIn = (zone: string) => {
    const midnight = zonedMidnight("2026-12-10", zone).toISOString();
    return calendarRow({
      title: "Feriado",
      all_day: true,
      starts_at: midnight,
      ends_at: midnight,
      timezone: zone,
    });
  };

  it.each(["Europe/Madrid", "Asia/Tokyo", "America/Los_Angeles"])(
    "%s: the reminder names its own date",
    (zone) => {
      const row = madeIn(zone);
      expect(reminderText(row, new Date("2026-12-08T12:00:00Z"))).toContain("A 10/12:");
      expect(reminderText(row, new Date("2026-12-09T12:00:00Z"))).toContain("Amanhã:");
      expect(reminderText(row, new Date("2026-12-10T12:00:00Z"))).toContain("Hoje:");
    },
  );

  it("keeps its date when only the zone changes", async () => {
    const rows = [madeIn("Europe/Lisbon")];
    const deps = {
      db: fakeCalendarDb(rows).db,
      send: async (_: unknown, method: "REQUEST" | "CANCEL") =>
        ({ ok: true, method, messageId: "<m@x>" }) as const,
    };
    for (const timezone of ["America/New_York", "Asia/Tokyo", "Europe/Lisbon"]) {
      const res = await updateEvent(rows[0]!.id, { timezone }, "owner", deps);
      if (!res.ok) throw new Error(res.error.message);
      expect(eventSpan(res.event), timezone).toEqual({ first: "2026-12-10", last: "2026-12-10" });
      expect(localTime(new Date(res.event.starts_at), timezone)).toBe("00:00");
    }
  });
});

describe("in English", () => {
  asInstance({ locale: "en", timeZone: "America/New_York" });

  it("writes dates day first, the month as a word", () => {
    expect(dayMonth("2026-05-07")).toBe("7 May");
    expect(weekLabel("2026-12-28")).toBe("28 Dec 2026 – 3 Jan 2027");
    expect(monthLabel("2026-05")).toBe("May 2026");
    expect(weekColumns()).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(agendaDayLabel("2026-12-07", "2026-12-07")).toBe("Today, 7 Dec");
    expect(agendaDayLabel("2026-12-09", "2026-12-07")).toBe("Wednesday, 9 Dec");
    expect(zoneCity()).toBe("New York");
    expect(zoneCity("America/Argentina/Buenos_Aires")).toBe("Buenos Aires");
  });

  it("writes the invitation, the reminder and a night event", () => {
    const row = calendarRow({
      title: "Dentist",
      starts_at: "2026-12-10T14:00:00.000Z",
      ends_at: "2026-12-10T15:00:00.000Z",
      timezone: "America/New_York",
      location: "Main St",
    });
    expect(describeWhen(row)).toBe("Thursday, 10 December 2026, 09:00–10:00");
    expect(describeWhen({ ...row, timezone: "Europe/Lisbon" })).toBe(
      "Thursday, 10 December 2026, 14:00–15:00 (Europe/Lisbon)",
    );
    expect(inviteText(row, "REQUEST", null).subject).toBe("Invite: Dentist");
    const reminder = (now: string) => reminderText(row, new Date(now));
    expect(reminder("2026-12-10T13:30:00Z")).toBe("⏰ In 30 min: Dentist at 09:00 (Main St)");
    expect(reminder("2026-12-09T13:30:00Z")).toBe(
      "⏰ In 24 h 30 min: Dentist at 09:00 tomorrow (Main St)",
    );
    expect(reminder("2026-12-05T14:00:00Z")).toBe(
      "⏰ In 5 days: Dentist at 09:00 on 10 Dec (Main St)",
    );
    const night = calendarRow({
      starts_at: "2026-12-11T03:00:00.000Z",
      ends_at: "2026-12-11T07:00:00.000Z",
    });
    expect(timeLabel(night, "2026-12-10")).toBe("from 22:00");
    expect(timeLabel(night, "2026-12-11")).toBe("until 02:00");
  });
});
