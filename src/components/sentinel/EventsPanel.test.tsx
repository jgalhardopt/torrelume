import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { EventsPanel } from "./EventsPanel";
import { FIXTURE_MANDATES, FIXTURE_NOW, FIXTURE_PAGE } from "./fixtures";

describe("EventsPanel", () => {
  it("lists open events by severity with the action taken, and marks one resolved", async () => {
    const user = userEvent.setup();
    const resolveEvent = vi.fn(async () => ({ ok: true as const, changed: true }));
    render(
      <EventsPanel
        open={FIXTURE_PAGE.openEvents}
        resolved={FIXTURE_PAGE.resolvedEvents}
        mandates={FIXTURE_MANDATES}
        now={new Date(FIXTURE_NOW)}
        resolveEvent={resolveEvent}
      />,
    );
    const rows = screen.getAllByTestId("event-row");
    expect(rows.map((r) => r.dataset.severity)).toEqual(["critical", "alert", "digest"]);
    expect(rows[0]).toHaveTextContent("Parar tudo");
    expect(rows[1]).toHaveTextContent("reviewer-sonnet");
    expect(rows[1]).toHaveTextContent("Pausou o mandato");

    await user.click(within(rows[1]!).getByTestId("event-resolve"));
    expect(resolveEvent).toHaveBeenCalledWith(409);
    expect(screen.getAllByTestId("event-row")).toHaveLength(2);
    expect(screen.getByTestId("events-tab-open")).toHaveTextContent("Abertos (2)");
  });

  it("shows a refusal and keeps the event", async () => {
    const user = userEvent.setup();
    render(
      <EventsPanel
        open={FIXTURE_PAGE.openEvents.slice(0, 1)}
        resolved={[]}
        mandates={[]}
        now={new Date(FIXTURE_NOW)}
        resolveEvent={vi.fn(async () => ({
          ok: false as const,
          error: { code: "not_found" as const, message: "Evento não encontrado." },
        }))}
      />,
    );
    await user.click(screen.getByTestId("event-resolve"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Evento não encontrado.");
    expect(screen.getAllByTestId("event-row")).toHaveLength(1);
  });

  it("the resolved tab shows when each was resolved, without the action button", async () => {
    const user = userEvent.setup();
    render(
      <EventsPanel
        open={[]}
        resolved={FIXTURE_PAGE.resolvedEvents}
        mandates={[]}
        now={new Date(FIXTURE_NOW)}
        resolveEvent={vi.fn()}
      />,
    );
    expect(screen.getByTestId("events-empty")).toHaveTextContent("Nenhum evento aberto");
    await user.click(screen.getByTestId("events-tab-resolved"));
    expect(screen.getByTestId("event-row")).toHaveTextContent("Resolvido");
    expect(screen.queryByTestId("event-resolve")).not.toBeInTheDocument();
  });

  // J (ADR-0022 D9) — a failed read is an error, never "a sentinela não viu nada".
  it("says the events could not be read instead of drawing the empty state", () => {
    render(
      <EventsPanel
        open={[]}
        resolved={[]}
        mandates={[]}
        now={new Date(FIXTURE_NOW)}
        resolveEvent={vi.fn()}
        failed
      />,
    );
    expect(screen.getByTestId("events-error")).toHaveTextContent(
      "Não foi possível ler os eventos.",
    );
    expect(screen.queryByTestId("events-empty")).not.toBeInTheDocument();
  });

  // The failed state offers the same retry as Aprovações, and no "(0)" over an unread list.
  it("offers 'Tentar de novo' when the events read failed", () => {
    render(
      <EventsPanel
        open={[]}
        resolved={[]}
        mandates={[]}
        now={new Date(FIXTURE_NOW)}
        resolveEvent={vi.fn()}
        failed
      />,
    );
    const error = screen.getByTestId("events-error");
    expect(within(error).getByRole("link", { name: "Tentar de novo" })).toHaveAttribute(
      "href",
      "/sentinela",
    );
    expect(error).not.toHaveTextContent(/pode não ser tudo/);
    expect(screen.getByTestId("events-tab-open")).toHaveTextContent(/^Abertos$/);
    expect(screen.queryByTestId("event-row")).not.toBeInTheDocument();
  });
});
