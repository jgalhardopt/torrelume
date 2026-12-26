/**
 * The calendar page's day arithmetic, in Lisbon, whatever zone runs the test
 * (run it under TZ=America/Los_Angeles and TZ=Asia/Tokyo too). Fixtures sit next to the clock
 * changes: Lisbon goes to summer time at 01:00 UTC on 29 Mar 2026 and back at 01:00 UTC on
 * 25 Oct 2026, and the cases pick instants whose UTC date is not their Lisbon date.
 */
import { describe, expect, it } from "vitest";

import { localTime, zonedDateTime, zoneOffsetMs } from "./time";
import {
  addMonths,
  agendaDayLabel,
  agendaGroups,
  calendarHref,
  eventSpan,
  eventsByDay,
  monthEnd,
  monthGridDays,
  monthLabel,
  monthWords,
  parseDate,
  parseMonth,
  parseVista,
  timeLabel,
  viewRange,
  visibleEvents,
  weekDays,
  weekLabel,
  weekStart,
  type CalendarEventView,
} from "./view";

const LISBON = "Europe/Lisbon";

function ev(over: Partial<CalendarEventView>): CalendarEventView {
  return {
    id: over.id ?? "e1",
    title: "Evento",
    starts_at: "2026-12-09T10:00:00.000Z",
    ends_at: "2026-12-09T11:00:00.000Z",
    all_day: false,
    timezone: LISBON,
    status: "scheduled",
    invite_status: "sent",
    location: null,
    project_id: null,
    task_id: null,
    ...over,
  };
}

describe("the fixtures are where we think the clock changes are", () => {
  it("2026: summer time from 29 Mar 01:00 UTC to 25 Oct 01:00 UTC", () => {
    expect(zoneOffsetMs(new Date("2026-03-29T00:59:00Z"), LISBON)).toBe(0);
    expect(zoneOffsetMs(new Date("2026-03-29T01:00:00Z"), LISBON)).toBe(3_600_000);
    expect(zoneOffsetMs(new Date("2026-10-25T00:59:00Z"), LISBON)).toBe(3_600_000);
    expect(zoneOffsetMs(new Date("2026-10-25T01:00:00Z"), LISBON)).toBe(0);
  });
});

describe("zonedDateTime", () => {
  it("reads a Lisbon wall time on each side of a change", () => {
    expect(zonedDateTime("2026-03-28", "10:00", LISBON).toISOString()).toBe(
      "2026-03-28T10:00:00.000Z",
    );
    expect(zonedDateTime("2026-03-29", "03:00", LISBON).toISOString()).toBe(
      "2026-03-29T02:00:00.000Z",
    );
    expect(zonedDateTime("2026-10-25", "10:00", LISBON).toISOString()).toBe(
      "2026-10-25T10:00:00.000Z",
    );
    expect(zonedDateTime("2026-07-01", "00:30", LISBON).toISOString()).toBe(
      "2026-06-30T23:30:00.000Z",
    );
    expect(localTime(new Date("2026-06-30T23:30:00Z"), LISBON)).toBe("00:30");
  });
});

describe("weeks", () => {
  it("start on Monday and have seven calendar days, also across a change", () => {
    expect(weekStart("2026-12-07")).toBe("2026-12-07");
    expect(weekStart("2026-12-13")).toBe("2026-12-07");
    expect(weekStart("2026-10-25")).toBe("2026-10-19");
    expect(weekDays("2026-10-19")).toEqual([
      "2026-10-19",
      "2026-10-20",
      "2026-10-21",
      "2026-10-22",
      "2026-10-23",
      "2026-10-24",
      "2026-10-25",
    ]);
  });

  it("have a title over one month, two months and two years", () => {
    expect(weekLabel("2026-12-07")).toBe("7–13 dez 2026");
    expect(weekLabel("2026-11-30")).toBe("30 nov – 6 dez 2026");
    expect(weekLabel("2026-12-28")).toBe("28 dez 2026 – 3 jan 2027");
  });
});

describe("which Lisbon day an event is on", () => {
  it("late March: 23:30 UTC on 29 Mar is already Monday 30 Mar in Lisbon", () => {
    const sat = ev({
      id: "sat",
      starts_at: "2026-03-28T23:30:00Z",
      ends_at: "2026-03-28T23:45:00Z",
    });
    const mon = ev({
      id: "mon",
      starts_at: "2026-03-29T23:30:00Z",
      ends_at: "2026-03-30T00:15:00Z",
    });
    expect(eventSpan(sat)).toEqual({ first: "2026-03-28", last: "2026-03-28" });
    expect(eventSpan(mon)).toEqual({ first: "2026-03-30", last: "2026-03-30" });
    const byDay = eventsByDay([sat, mon], weekDays("2026-03-23"));
    expect(byDay.get("2026-03-28")!.map((e) => e.id)).toEqual(["sat"]);
    expect(byDay.get("2026-03-29")).toEqual([]);
    expect(timeLabel(mon, "2026-03-30")).toBe("00:30–01:15");
  });

  it("late October: 23:30 UTC on 24 Oct is Sunday 25 Oct, 23:30 UTC on 25 Oct still Sunday", () => {
    const early = ev({
      id: "early",
      starts_at: "2026-10-24T23:30:00Z",
      ends_at: "2026-10-25T00:30:00Z",
    });
    const late = ev({
      id: "late",
      starts_at: "2026-10-25T23:00:00Z",
      ends_at: "2026-10-25T23:30:00Z",
    });
    const byDay = eventsByDay([late, early], weekDays("2026-10-19"));
    expect(byDay.get("2026-10-24")).toEqual([]);
    expect(byDay.get("2026-10-25")!.map((e) => e.id)).toEqual(["early", "late"]);
    expect(timeLabel(early, "2026-10-25")).toBe("00:30–01:30");
  });

  it("an all-day event covers its first to its last day inclusive, at Lisbon midnight", () => {
    // 29–30 Mar 2026: midnight of the 29th is +00, of the 30th +01.
    const allDay = ev({
      all_day: true,
      starts_at: "2026-03-29T00:00:00Z",
      ends_at: "2026-03-29T23:00:00Z",
    });
    expect(eventSpan(allDay)).toEqual({ first: "2026-03-29", last: "2026-03-30" });
    const byDay = eventsByDay([allDay], weekDays("2026-03-23"));
    expect(byDay.get("2026-03-29")).toHaveLength(1);
    expect(byDay.get("2026-03-28")).toHaveLength(0);
    expect(timeLabel(allDay, "2026-03-29")).toBe("Dia inteiro");
  });

  it("a timed event that ends at midnight does not spill into the next day", () => {
    const e = ev({ starts_at: "2026-12-09T22:00:00Z", ends_at: "2026-12-10T00:00:00Z" });
    expect(eventSpan(e)).toEqual({ first: "2026-12-09", last: "2026-12-09" });
    const overnight = ev({ starts_at: "2026-12-09T22:00:00Z", ends_at: "2026-12-10T02:00:00Z" });
    expect(timeLabel(overnight, "2026-12-09")).toBe("desde 22:00");
    expect(timeLabel(overnight, "2026-12-10")).toBe("até 02:00");
  });

  it("puts all-day first, then by start", () => {
    const a = ev({ id: "a", starts_at: "2026-12-09T15:00:00Z", ends_at: "2026-12-09T16:00:00Z" });
    const b = ev({ id: "b", starts_at: "2026-12-09T08:00:00Z", ends_at: "2026-12-09T09:00:00Z" });
    const c = ev({
      id: "c",
      all_day: true,
      starts_at: "2026-12-09T00:00:00Z",
      ends_at: "2026-12-09T00:00:00Z",
    });
    expect(
      eventsByDay([a, b, c], ["2026-12-09"])
        .get("2026-12-09")!
        .map((e) => e.id),
    ).toEqual(["c", "b", "a"]);
  });
});

describe("the agenda", () => {
  it("groups the next 30 days, only days with something, and hides cancelled unless asked", () => {
    const today = "2026-12-07";
    const soon = ev({
      id: "soon",
      starts_at: "2026-12-08T10:00:00Z",
      ends_at: "2026-12-08T11:00:00Z",
    });
    const far = ev({
      id: "far",
      starts_at: "2027-01-20T10:00:00Z",
      ends_at: "2027-01-20T11:00:00Z",
    });
    const gone = ev({ id: "gone", status: "cancelled" });
    const groups = agendaGroups(visibleEvents([soon, far, gone], false), today);
    expect(groups.map((g) => g.day)).toEqual(["2026-12-08"]);
    expect(agendaGroups(visibleEvents([soon, gone], true), today).map((g) => g.day)).toEqual([
      "2026-12-08",
      "2026-12-09",
    ]);
    expect(agendaDayLabel("2026-12-07", today)).toBe("Hoje, 7 dez");
    expect(agendaDayLabel("2026-12-08", today)).toBe("Amanhã, 8 dez");
    expect(agendaDayLabel("2026-12-09", today)).toBe("Quarta-feira, 9 dez");
  });
});

describe("the views", () => {
  it("reads ?vista=, anything else is the week", () => {
    expect(parseVista("mes")).toBe("mes");
    expect(parseVista("7d")).toBe("7d");
    expect(parseVista("30d")).toBe("30d");
    expect(parseVista("90d")).toBe("90d");
    expect(parseVista("semana")).toBe("semana");
    expect(parseVista(undefined)).toBe("semana");
    expect(parseVista("")).toBe("semana");
    expect(parseVista("MES")).toBe("semana");
    expect(parseVista("365d")).toBe("semana");
    expect(parseVista(["mes", "7d"])).toBe("semana");
  });

  it("reads ?mes= and ?semana=, refusing what is not a real month or day", () => {
    expect(parseMonth("2026-12")).toBe("2026-12");
    expect(parseMonth("2026-13")).toBeNull();
    expect(parseMonth("2026-00")).toBeNull();
    expect(parseMonth("2026-1")).toBeNull();
    expect(parseMonth("2026-12-01")).toBeNull();
    expect(parseMonth(["2026-12"])).toBeNull();
    expect(parseMonth(undefined)).toBeNull();
    expect(parseDate("2028-02-29")).toBe("2028-02-29");
    expect(parseDate("2027-02-29")).toBeNull();
    expect(parseDate("amanhã")).toBeNull();
  });

  it("moves a month at a time, December to January and back", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2027-01", -1)).toBe("2026-12");
    expect(addMonths("2026-01", -13)).toBe("2024-12");
    expect(addMonths("2026-03", 0)).toBe("2026-03");
    expect(monthEnd("2026-12")).toBe("2026-12-31");
    expect(monthEnd("2026-11")).toBe("2026-11-30");
  });

  it("draws February 2028 (leap year) to the 29th, in whole Monday-first weeks", () => {
    expect(monthEnd("2028-02")).toBe("2028-02-29");
    const days = monthGridDays("2028-02");
    // 1 Feb 2028 is a Tuesday; 29 Feb a Tuesday too.
    expect(days[0]).toBe("2028-01-31");
    expect(days.at(-1)).toBe("2028-03-05");
    expect(days).toHaveLength(35);
    expect(days).toContain("2028-02-29");
  });

  it("draws four rows when the month starts on a Monday and has 28 days, six when it spills", () => {
    // 1 Feb 2027 is a Monday, 28 Feb a Sunday.
    const feb = monthGridDays("2027-02");
    expect(feb).toHaveLength(28);
    expect([feb[0], feb.at(-1)]).toEqual(["2027-02-01", "2027-02-28"]);
    // 1 Aug 2027 is a Sunday and August has 31 days: six weeks.
    const aug = monthGridDays("2027-08");
    expect(aug).toHaveLength(42);
    expect([aug[0], aug.at(-1)]).toEqual(["2027-07-26", "2027-09-05"]);
  });

  it("keeps calendar days across a clock change: March and October 2026 in Lisbon", () => {
    const march = monthGridDays("2026-03");
    expect(march[0]).toBe("2026-02-23");
    expect(march.at(-1)).toBe("2026-04-05");
    expect(march).toHaveLength(42);
    expect(new Set(march).size).toBe(42);
    expect(march.indexOf("2026-03-30") - march.indexOf("2026-03-29")).toBe(1);
    const october = monthGridDays("2026-10");
    expect([october[0], october.at(-1)]).toEqual(["2026-09-28", "2026-11-01"]);
    expect(october.filter((d) => d === "2026-10-25")).toHaveLength(1);
    expect(october.filter((d) => d === "2026-10-26")).toHaveLength(1);
  });

  it("reads only the span each view needs", () => {
    const today = "2026-12-09";
    expect(viewRange("semana", { today })).toEqual({ from: "2026-12-07", to: "2026-12-14" });
    expect(viewRange("semana", { today, semana: "2026-12-31" })).toEqual({
      from: "2026-12-28",
      to: "2027-01-04",
    });
    expect(viewRange("mes", { today })).toEqual({ from: "2026-11-30", to: "2027-01-04" });
    expect(viewRange("mes", { today, mes: "2027-01" })).toEqual({
      from: "2026-12-28",
      to: "2027-02-01",
    });
    expect(viewRange("7d", { today })).toEqual({ from: today, to: "2026-12-16" });
    expect(viewRange("30d", { today })).toEqual({ from: today, to: "2027-01-08" });
    expect(viewRange("90d", { today })).toEqual({ from: today, to: "2027-03-09" });
    // The anchors of other views are ignored.
    expect(viewRange("7d", { today, semana: "2027-05-03", mes: "2027-05" }).from).toBe(today);
  });

  it("builds each view's URL; the week stays the default and out of the query", () => {
    expect(calendarHref({})).toBe("/calendario");
    expect(calendarHref({ vista: "semana", semana: "2026-12-14" })).toBe(
      "/calendario?semana=2026-12-14",
    );
    expect(calendarHref({ vista: "mes" })).toBe("/calendario?vista=mes");
    expect(calendarHref({ vista: "mes", mes: "2027-01", semana: "2026-12-14" })).toBe(
      "/calendario?vista=mes&mes=2027-01",
    );
    expect(calendarHref({ vista: "90d", semana: "2026-12-14" })).toBe("/calendario?vista=90d");
  });

  it("names a month in a title and in a sentence", () => {
    expect(monthLabel("2026-12")).toBe("Dezembro de 2026");
    expect(monthLabel("2027-03")).toBe("Março de 2027");
    expect(monthWords("2027-01")).toBe("janeiro de 2027");
  });
});
