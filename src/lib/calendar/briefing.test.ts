/**
 * The briefing's "Agenda de hoje": the Lisbon day window (clock changes included) and
 * the section built from the rows. Lisbon goes to summer time at 01:00 UTC on 29 Mar 2026 and back
 * at 01:00 UTC on 25 Oct 2026; the fixtures pick instants whose UTC date is not their Lisbon date.
 */
import { describe, expect, it } from "vitest";

import {
  AGENDA_TODAY_MAX,
  agendaTodaySectionSchema,
  buildAgendaToday,
  lisbonDayWindow,
  withTaskTitles,
} from "./briefing";
import type { CalendarEventView } from "./view";

const HOUR = 3_600_000;

function ev(over: Partial<CalendarEventView>): CalendarEventView {
  return {
    id: over.id ?? "e1",
    title: "Evento",
    starts_at: "2026-12-08T10:00:00.000Z",
    ends_at: "2026-12-08T11:00:00.000Z",
    all_day: false,
    timezone: "Europe/Lisbon",
    status: "scheduled",
    invite_status: "sent",
    location: null,
    project_id: null,
    task_id: null,
    ...over,
  };
}

describe("lisbonDayWindow", () => {
  it("is midnight to midnight UTC in winter", () => {
    const w = lisbonDayWindow(new Date("2026-12-08T08:30:00.000Z"));
    expect(w.date).toBe("2026-12-08");
    expect(w.from.toISOString()).toBe("2026-12-08T00:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-12-09T00:00:00.000Z");
  });

  it("starts at 23:00 UTC the day before in summer", () => {
    const w = lisbonDayWindow(new Date("2026-07-01T12:00:00.000Z"));
    expect(w.date).toBe("2026-07-01");
    expect(w.from.toISOString()).toBe("2026-06-30T23:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-07-01T23:00:00.000Z");
  });

  it("is Alex's day just after Lisbon midnight, when UTC is still on the day before", () => {
    // 00:15 in Lisbon on 1 July is 23:15 UTC on 30 June.
    const w = lisbonDayWindow(new Date("2026-06-30T23:15:00.000Z"));
    expect(w.date).toBe("2026-07-01");
    expect(w.from.toISOString()).toBe("2026-06-30T23:00:00.000Z");
  });

  it("is 23 hours long on 29 March (spring forward)", () => {
    const w = lisbonDayWindow(new Date("2026-03-29T12:00:00.000Z"));
    expect(w.date).toBe("2026-03-29");
    expect(w.from.toISOString()).toBe("2026-03-29T00:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-03-29T23:00:00.000Z");
    expect(w.to.getTime() - w.from.getTime()).toBe(23 * HOUR);
  });

  it("is 25 hours long on 25 October (fall back)", () => {
    const w = lisbonDayWindow(new Date("2026-10-25T12:00:00.000Z"));
    expect(w.date).toBe("2026-10-25");
    expect(w.from.toISOString()).toBe("2026-10-24T23:00:00.000Z");
    expect(w.to.toISOString()).toBe("2026-10-26T00:00:00.000Z");
    expect(w.to.getTime() - w.from.getTime()).toBe(25 * HOUR);
  });

  it("keeps the late evening of a clock-change day on that day", () => {
    // 23:30 Lisbon on 25 Oct (WET again) is 23:30 UTC; 23:30 Lisbon on 29 Mar (WEST) is 22:30 UTC.
    expect(lisbonDayWindow(new Date("2026-10-25T23:30:00.000Z")).date).toBe("2026-10-25");
    expect(lisbonDayWindow(new Date("2026-03-29T22:30:00.000Z")).date).toBe("2026-03-29");
    expect(lisbonDayWindow(new Date("2026-03-29T23:00:00.000Z")).date).toBe("2026-03-30");
  });
});

describe("buildAgendaToday", () => {
  const today = "2026-12-08";

  it("puts all-day events first, then timed ones by start, with Lisbon time words", () => {
    const section = buildAgendaToday(
      [
        ev({
          id: "late",
          title: "Reunião",
          starts_at: "2026-12-08T14:00:00.000Z",
          ends_at: "2026-12-08T15:00:00.000Z",
        }),
        ev({
          id: "early",
          title: "Dentista",
          location: "Lumeira",
          starts_at: "2026-12-08T09:30:00.000Z",
          ends_at: "2026-12-08T10:00:00.000Z",
        }),
        ev({
          id: "allday",
          title: "Feriado",
          all_day: true,
          starts_at: "2026-12-08T00:00:00.000Z",
          ends_at: "2026-12-08T00:00:00.000Z",
        }),
      ],
      today,
    );
    expect(section.date).toBe(today);
    expect(section.timezone).toBe("Europe/Lisbon");
    expect(section.total).toBe(3);
    expect(section.events.map((e) => [e.id, e.time_pt])).toEqual([
      ["allday", "Dia inteiro"],
      ["early", "09:30–10:00"],
      ["late", "14:00–15:00"],
    ]);
    expect(section.events[1]).toMatchObject({
      location: "Lumeira",
      task_id: null,
      task_title: null,
    });
    expect(() => agendaTodaySectionSchema.parse(section)).not.toThrow();
  });

  it("leaves out cancelled events and anything that does not cover today", () => {
    const section = buildAgendaToday(
      [
        ev({ id: "cancelled", status: "cancelled" }),
        // Ends at today's midnight: it belongs to yesterday, though the window query lets it in.
        ev({
          id: "yesterday",
          starts_at: "2026-12-07T23:00:00.000Z",
          ends_at: "2026-12-08T00:00:00.000Z",
        }),
        ev({
          id: "tomorrow",
          starts_at: "2026-12-09T09:00:00.000Z",
          ends_at: "2026-12-09T10:00:00.000Z",
        }),
        ev({ id: "kept" }),
      ],
      today,
    );
    expect(section.events.map((e) => e.id)).toEqual(["kept"]);
    expect(section.total).toBe(1);
  });

  it("is an empty list, not null, on a day with nothing", () => {
    const section = buildAgendaToday([], today);
    expect(section).toEqual({ date: today, timezone: "Europe/Lisbon", events: [], total: 0 });
  });

  it("names the part of an overnight event that falls today", () => {
    const night = ev({
      id: "night",
      starts_at: "2026-12-07T22:00:00.000Z",
      ends_at: "2026-12-08T02:00:00.000Z",
    });
    expect(buildAgendaToday([night], today).events[0]?.time_pt).toBe("até 02:00");
    expect(buildAgendaToday([night], "2026-12-07").events[0]?.time_pt).toBe("desde 22:00");
  });

  it("lists a summer all-day event on its Lisbon day, not its UTC date", () => {
    const summer = ev({
      id: "summer",
      all_day: true,
      starts_at: "2026-06-30T23:00:00.000Z",
      ends_at: "2026-06-30T23:00:00.000Z",
    });
    expect(buildAgendaToday([summer], "2026-07-01").total).toBe(1);
    expect(buildAgendaToday([summer], "2026-06-30").total).toBe(0);
  });

  it("reads an event on 25 October's repeated hour in that day's offset", () => {
    // 01:30 WEST = 00:30 UTC; 01:30 WET = 01:30 UTC: both on 25 Oct in Lisbon.
    const section = buildAgendaToday(
      [
        ev({
          id: "second",
          starts_at: "2026-10-25T01:30:00.000Z",
          ends_at: "2026-10-25T02:00:00.000Z",
        }),
        ev({
          id: "first",
          starts_at: "2026-10-25T00:30:00.000Z",
          ends_at: "2026-10-25T00:45:00.000Z",
        }),
      ],
      "2026-10-25",
    );
    expect(section.events.map((e) => [e.id, e.time_pt])).toEqual([
      ["first", "01:30–01:45"],
      ["second", "01:30–02:00"],
    ]);
  });

  it("caps the list and still counts every event", () => {
    const many = Array.from({ length: AGENDA_TODAY_MAX + 5 }, (_, i) =>
      ev({
        id: `e${i}`,
        starts_at: new Date(Date.parse("2026-12-08T08:00:00.000Z") + i * 60_000).toISOString(),
        ends_at: new Date(Date.parse("2026-12-08T08:30:00.000Z") + i * 60_000).toISOString(),
      }),
    );
    const section = buildAgendaToday(many, today);
    expect(section.events).toHaveLength(AGENDA_TODAY_MAX);
    expect(section.total).toBe(AGENDA_TODAY_MAX + 5);
    expect(section.events[0]?.id).toBe("e0");
  });
});

describe("withTaskTitles", () => {
  it("fills the linked task's title, says when it is a colleague's, and leaves an unknown task null", () => {
    const section = buildAgendaToday(
      [
        ev({ id: "a", task_id: "t1" }),
        ev({ id: "b", task_id: "gone", starts_at: "2026-12-08T12:00:00.000Z" }),
        ev({ id: "c", starts_at: "2026-12-08T13:00:00.000Z" }),
        ev({ id: "d", task_id: "t2", starts_at: "2026-12-08T14:00:00.000Z" }),
      ],
      "2026-12-08",
    );
    const filled = withTaskTitles(
      section,
      new Map([
        ["t1", { title: "Marcar o dentista", edited_by: null }],
        ["t2", { title: "Pay", edited_by: "ana" }],
      ]),
    );
    expect(
      filled.events.map((e) => [e.id, e.task_id, e.task_title, e.task_colleague_text]),
    ).toEqual([
      ["a", "t1", "Marcar o dentista", false],
      ["b", "gone", null, false],
      ["c", null, null, false],
      ["d", "t2", "Pay", true],
    ]);
  });
});
