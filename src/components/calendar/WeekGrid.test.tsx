/**
 * The week puts each event on its Lisbon day, across the clock changes: Lisbon
 * moves to summer time at 01:00 UTC on 29 Mar 2026 and back at 01:00 UTC on 25 Oct 2026, and each
 * case uses an instant whose UTC date is not its Lisbon date. Passes under any TZ.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { weekDays } from "@/lib/calendar/view";

import { calendarEvent } from "./fixtures";
import { WeekGrid } from "./WeekGrid";

const titlesOn = (day: string): string[] =>
  within(screen.getByTestId(`week-day-${day}`))
    .queryAllByTestId("week-event")
    .map((button) => button.textContent ?? "");

describe("WeekGrid", () => {
  it("late March: 23:30 UTC on Sunday 29 Mar is Monday 30 Mar 00:30 in Lisbon", () => {
    const saturday = calendarEvent({
      id: "sat",
      title: "Sábado à noite",
      starts_at: "2026-03-28T23:30:00.000Z",
      ends_at: "2026-03-28T23:50:00.000Z",
    });
    const monday = calendarEvent({
      id: "mon",
      title: "Segunda cedo",
      starts_at: "2026-03-29T23:30:00.000Z",
      ends_at: "2026-03-30T00:30:00.000Z",
    });
    const { unmount } = render(
      <WeekGrid
        days={weekDays("2026-03-23")}
        today="2026-03-23"
        events={[saturday, monday]}
        onOpen={vi.fn()}
      />,
    );
    expect(titlesOn("2026-03-28")).toEqual(["23:30–23:50Sábado à noite"]);
    expect(titlesOn("2026-03-29")).toEqual([]);
    unmount();

    render(
      <WeekGrid
        days={weekDays("2026-03-30")}
        today="2026-03-23"
        events={[saturday, monday]}
        onOpen={vi.fn()}
      />,
    );
    expect(titlesOn("2026-03-30")).toEqual(["00:30–01:30Segunda cedo"]);
  });

  it("late October: 23:30 UTC on Saturday 24 Oct is Sunday 25 Oct in Lisbon", () => {
    const sunday = calendarEvent({
      id: "sun",
      title: "Domingo cedo",
      starts_at: "2026-10-24T23:30:00.000Z",
      ends_at: "2026-10-25T00:30:00.000Z",
    });
    const sundayNight = calendarEvent({
      id: "sun-night",
      title: "Domingo à noite",
      starts_at: "2026-10-25T23:00:00.000Z",
      ends_at: "2026-10-25T23:30:00.000Z",
    });
    render(
      <WeekGrid
        days={weekDays("2026-10-19")}
        today="2026-10-19"
        events={[sundayNight, sunday]}
        onOpen={vi.fn()}
      />,
    );
    expect(titlesOn("2026-10-24")).toEqual([]);
    expect(titlesOn("2026-10-25")).toEqual([
      "00:30–01:30Domingo cedo",
      "23:00–23:30Domingo à noite",
    ]);
  });

  it("an all-day event over the change covers both days; a click opens the event", async () => {
    const onOpen = vi.fn();
    const allDay = calendarEvent({
      title: "Feira",
      all_day: true,
      starts_at: "2026-03-29T00:00:00.000Z",
      ends_at: "2026-03-29T23:00:00.000Z",
    });
    render(
      <WeekGrid
        days={weekDays("2026-03-23")}
        today="2026-03-23"
        events={[allDay]}
        onOpen={onOpen}
      />,
    );
    expect(titlesOn("2026-03-29")).toEqual(["Dia inteiroFeira"]);
    expect(titlesOn("2026-03-28")).toEqual([]);
    await userEvent.click(within(screen.getByTestId("week-day-2026-03-29")).getByRole("button"));
    expect(onOpen).toHaveBeenCalledWith(allDay);
  });
});
