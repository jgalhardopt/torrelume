/**
 * The month grid: whole Monday-first weeks, the other months' days marked outside,
 * today in Teal, each event on its Lisbon day across the March clock change, a click opening the
 * event, and "+n" past three titles linking to that day's week. Passes under any TZ.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { monthGridDays } from "@/lib/calendar/view";

import { calendarEvent } from "./fixtures";
import { MONTH_CELL_EVENTS, MonthGrid } from "./MonthGrid";

const titlesOn = (day: string): string[] =>
  within(screen.getByTestId(`month-day-${day}`))
    .queryAllByTestId("month-event")
    .map((button) => button.textContent ?? "");

describe("MonthGrid", () => {
  it("draws whole weeks Monday first, the other months' days outside, today marked", () => {
    render(
      <MonthGrid
        month="2026-12"
        days={monthGridDays("2026-12")}
        today="2026-12-09"
        events={[]}
        onOpen={vi.fn()}
      />,
    );
    const cells = within(screen.getByTestId("month-grid")).getAllByRole("listitem");
    expect(cells).toHaveLength(35);
    expect(cells[0]).toHaveAttribute("data-testid", "month-day-2026-11-30");
    expect(cells[0]).toHaveAttribute("data-outside", "true");
    expect(cells.at(-1)).toHaveAttribute("data-testid", "month-day-2027-01-03");
    expect(screen.getByTestId("month-day-2026-12-01")).not.toHaveAttribute("data-outside");
    const today = screen.getByTestId("month-day-2026-12-09");
    expect(today).toHaveClass("wide:border-teal");
    expect(within(today).getByText("(hoje)")).toBeInTheDocument();
    expect(today.querySelector("h3")).toHaveClass("text-teal");
  });

  it("late March 2026: 23:30 UTC on Sunday 29 Mar is Monday 30 Mar in Lisbon", () => {
    const monday = calendarEvent({
      id: "mon",
      title: "Segunda cedo",
      starts_at: "2026-03-29T23:30:00.000Z",
      ends_at: "2026-03-30T00:30:00.000Z",
    });
    const saturday = calendarEvent({
      id: "sat",
      title: "Sábado à noite",
      starts_at: "2026-03-28T23:30:00.000Z",
      ends_at: "2026-03-28T23:50:00.000Z",
    });
    render(
      <MonthGrid
        month="2026-03"
        days={monthGridDays("2026-03")}
        today="2026-03-01"
        events={[monday, saturday]}
        onOpen={vi.fn()}
      />,
    );
    expect(titlesOn("2026-03-28")).toEqual(["23:30–23:50Sábado à noite"]);
    expect(titlesOn("2026-03-29")).toEqual([]);
    expect(titlesOn("2026-03-30")).toEqual(["00:30–01:30Segunda cedo"]);
  });

  it("opens an event on click; past three titles a «+n» links to that day's week", async () => {
    const onOpen = vi.fn();
    const events = Array.from({ length: MONTH_CELL_EVENTS + 2 }, (_, i) =>
      calendarEvent({
        id: `e${i}`,
        title: `Evento ${i + 1}`,
        starts_at: `2026-12-10T0${i + 1}:00:00.000Z`,
        ends_at: `2026-12-10T0${i + 1}:30:00.000Z`,
      }),
    );
    render(
      <MonthGrid
        month="2026-12"
        days={monthGridDays("2026-12")}
        today="2026-12-09"
        events={events}
        onOpen={onOpen}
      />,
    );
    const cell = screen.getByTestId("month-day-2026-12-10");
    const buttons = within(cell).getAllByTestId("month-event");
    // Every event is in the DOM (a phone lists them all); the wide grid hides those past three.
    expect(buttons).toHaveLength(5);
    expect(buttons[2]!.parentElement).not.toHaveClass("wide:hidden");
    expect(buttons[3]!.parentElement).toHaveClass("wide:hidden");
    const more = within(cell).getByTestId("month-more");
    expect(more).toHaveTextContent("+2");
    expect(more).toHaveAttribute("href", "/calendario?semana=2026-12-07");
    expect(more).toHaveAccessibleName("Mais 2 em 10 dez: ver a semana");

    await userEvent.click(buttons[0]!);
    expect(onOpen).toHaveBeenCalledWith(events[0]);
  });
});
