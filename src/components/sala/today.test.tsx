import { render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
}));

import type { AgendaTodayEvent, AgendaTodaySection } from "@/lib/calendar/briefing";

import { mailLine } from "./MailUnreadRow";
import { TODAY_ROWS, TodayBlock, eventMoment } from "./TodayBlock";

const NOW = "2026-12-12T11:00:00.000Z";

function event(over: Partial<AgendaTodayEvent>): AgendaTodayEvent {
  return {
    id: over.id ?? "e1",
    title: "Reunião",
    starts_at: "2026-12-12T10:30:00.000Z",
    ends_at: "2026-12-12T11:30:00.000Z",
    all_day: false,
    location: null,
    time_pt: "10:30–11:30",
    task_id: null,
    task_title: null,
    task_colleague_text: false,
    ...over,
  };
}

const section = (events: AgendaTodayEvent[], total = events.length): AgendaTodaySection => ({
  date: "2026-12-12",
  timezone: "Europe/Lisbon",
  events,
  total,
});

describe("eventMoment", () => {
  it("is past, now or later against the clock; all-day is now", () => {
    expect(eventMoment(event({ ends_at: "2026-12-12T10:00:00.000Z" }), NOW)).toBe("past");
    expect(eventMoment(event({}), NOW)).toBe("now");
    expect(eventMoment(event({ starts_at: "2026-12-12T15:00:00.000Z" }), NOW)).toBe("later");
    expect(eventMoment(event({ all_day: true }), NOW)).toBe("now");
  });
});

describe("mailLine", () => {
  it("never shows an unknown figure as zero", () => {
    expect(mailLine(null)).toBe("Abrir o Correio");
    expect(mailLine(0)).toBe("Nada por ler");
    expect(mailLine(1)).toBe("1 mensagem por ler");
    expect(mailLine(12)).toBe("12 mensagens por ler");
    // No account at all is not an empty inbox.
    expect(mailLine(0, false)).toBe("Adicionar uma conta");
  });
});

describe("TodayBlock", () => {
  it("lists today's events with their moment, and the mail row", () => {
    render(
      <TodayBlock
        now={NOW}
        result={{
          ok: true,
          data: section([
            event({
              id: "a",
              title: "Café",
              ends_at: "2026-12-12T09:00:00.000Z",
              time_pt: "08:30–09:00",
            }),
            event({ id: "b", title: "Obra", location: "Riverside" }),
            event({
              id: "c",
              title: "Jantar",
              starts_at: "2026-12-12T19:00:00.000Z",
              ends_at: "2026-12-12T21:00:00.000Z",
            }),
          ]),
        }}
      />,
    );
    const rows = screen.getAllByTestId("sala-today-event");
    expect(rows.map((r) => r.getAttribute("data-moment"))).toEqual(["past", "now", "later"]);
    expect(within(rows[1]!).getByText("agora")).toBeInTheDocument();
    expect(within(rows[1]!).getByText("Riverside")).toBeInTheDocument();
    expect(rows[0]).toHaveAttribute("href", "/calendario");
    // Outside a ShellNav the figure is unknown: a way in, never "0".
    expect(screen.getByTestId("sala-today-mail")).toHaveTextContent("Abrir o Correio");
    expect(screen.getByTestId("sala-today-mail")).toHaveAttribute("href", "/correio");
  });

  it("caps the rows and says how many more the Agenda has", () => {
    const many = Array.from({ length: TODAY_ROWS }, (_, i) => event({ id: `e${i}` }));
    render(<TodayBlock now={NOW} result={{ ok: true, data: section(many, TODAY_ROWS + 3) }} />);
    expect(screen.getAllByTestId("sala-today-event")).toHaveLength(TODAY_ROWS);
    expect(screen.getByTestId("sala-today-more")).toHaveTextContent("mais 3 na Agenda");
  });

  it("has an empty state and an error state, and the mail row in both", () => {
    const { unmount } = render(<TodayBlock now={NOW} result={{ ok: true, data: section([]) }} />);
    expect(screen.getByTestId("sala-today-empty")).toHaveTextContent("Sem eventos hoje");
    expect(screen.getByTestId("sala-today-mail")).toBeInTheDocument();
    unmount();
    render(<TodayBlock now={NOW} result={{ ok: false }} />);
    expect(screen.getByTestId("sala-today-error")).toBeInTheDocument();
    expect(screen.getByTestId("sala-today-mail")).toBeInTheDocument();
  });
});
