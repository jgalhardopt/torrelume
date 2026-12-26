import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { FIXTURE_NOW, FIXTURE_SESSIONS } from "./fixtures";
import { SessionsPanel } from "./SessionsPanel";

describe("SessionsPanel", () => {
  it("lists the latest session per mandate: agent, project, cwd basename, start, last event, ended", () => {
    render(<SessionsPanel sessions={FIXTURE_SESSIONS} now={new Date(FIXTURE_NOW)} />);
    const rows = screen.getAllByTestId("session-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveAttribute("data-ended", "false");
    expect(rows[0]).toHaveTextContent("alex-mac");
    expect(rows[0]).toHaveTextContent("torrelume");
    expect(rows[0]).toHaveTextContent("wt-torrelume-wave-a");
    expect(rows[0]).toHaveTextContent("início há 1 h");
    expect(rows[0]).toHaveTextContent("último sinal há 12 min");
    expect(rows[0]).not.toHaveTextContent("terminou");
    expect(rows[1]).toHaveAttribute("data-ended", "true");
    expect(rows[1]).toHaveTextContent("terminou há 4 h");
  });

  it("says when there is none, and when the read failed", () => {
    const { rerender } = render(<SessionsPanel sessions={[]} now={new Date(FIXTURE_NOW)} />);
    expect(screen.getByTestId("sessions-panel")).toHaveTextContent("Nenhuma sessão registada.");
    rerender(<SessionsPanel sessions={null} now={new Date(FIXTURE_NOW)} />);
    expect(screen.getByTestId("sessions-unavailable")).toHaveTextContent(
      "Não foi possível ler as sessões.",
    );
  });
});
