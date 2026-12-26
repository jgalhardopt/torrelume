/**
 * ADR-0029 D6, A1 (2): Sentinela "Voz": the month's € and today's minutes against
 * their caps (Lisbon windows), the per-call limit, calls this month, "Parar tudo", and a failed
 * read said out loud.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { voicePanelNumbers, type VoicePanelData } from "@/lib/voice/calls-view";

import { VoicePanel } from "./VoicePanel";

const LIMITS = { maxMinutes: 30, dayMinutes: 120, monthEur: 30 };
const NOW = new Date("2026-07-01T10:00:00Z");

const DATA: VoicePanelData = voicePanelNumbers({
  ledger: [
    { cost_eur: 12, occurred_at: "2026-06-30T23:30:00Z" }, // 1 Jul, Lisbon: counts
    { cost_eur: 6, occurred_at: "2026-07-01T09:00:00Z" },
    { cost_eur: 99, occurred_at: "2026-06-30T22:59:59Z" }, // 30 Jun, Lisbon: not this month
  ],
  calls: [
    {
      id: "a",
      started_at: "2026-06-30T23:30:00Z",
      ended_at: "2026-06-30T23:40:00Z",
      seconds: 600,
      max_seconds: 1800,
      cost_eur: 12,
    },
    {
      id: "b",
      started_at: "2026-07-01T09:00:00Z",
      ended_at: "2026-07-01T09:50:00Z",
      seconds: 3000,
      max_seconds: 3000,
      cost_eur: 6,
    },
  ],
  limits: LIMITS,
  now: NOW,
  stopped: false,
});

describe("VoicePanel", () => {
  it("shows this Lisbon month's spend, today's minutes, the per-call limit and the calls", () => {
    render(<VoicePanel data={DATA} />);
    expect(screen.getByRole("heading", { name: "Voz" })).toBeInTheDocument();
    expect(screen.getByTestId("voice-month")).toHaveTextContent("18,00 € de 30,00 €");
    expect(
      screen.getByRole("meter", { name: /^Gasto de voz do mês \(Lisboa\): 18,00\s€ de 30,00\s€$/ }),
    ).toHaveAttribute("aria-valuenow", "60");
    expect(screen.getByTestId("voice-day")).toHaveTextContent("60 de 120 min");
    expect(screen.getByRole("meter", { name: /^Minutos de voz hoje \(Lisboa\)/ })).toHaveAttribute(
      "aria-valuenow",
      "50",
    );
    expect(screen.getByTestId("voice-call-limit")).toHaveTextContent("até 30 min");
    expect(screen.getByTestId("voice-calls")).toHaveTextContent("2");
    expect(screen.getByTestId("voice-stopped")).toHaveTextContent("Voz disponível.");
    expect(screen.queryByTestId("voice-open-call")).toBeNull();
    // Orange from half the cap (the Sentinela's spend tones).
    expect(screen.getByTestId("voice-month").className).toContain("text-orange");
  });

  it("does not call the voice available without the model's key", () => {
    render(<VoicePanel data={{ ...DATA, configured: false }} />);
    const line = screen.getByTestId("voice-stopped");
    expect(line).toHaveTextContent("GEMINI_VOICE_API_KEY");
    expect(line).not.toHaveTextContent("Voz disponível");
  });

  it("says when «Parar tudo» holds and when a call is open", () => {
    render(<VoicePanel data={{ ...DATA, stopped: true, openCall: true }} />);
    expect(screen.getByTestId("voice-stopped")).toHaveTextContent("Voz parada pelo «Parar tudo»");
    expect(screen.getByTestId("voice-open-call")).toHaveTextContent("conta pelo máximo");
  });

  it("says a failed read, never zero", () => {
    render(
      <VoicePanel
        data={{ ...DATA, monthEur: null, callsThisMonth: null, daySeconds: null, stopped: null }}
      />,
    );
    expect(screen.getByTestId("voice-month")).toHaveTextContent("não foi possível ler");
    expect(screen.getByTestId("voice-day")).toHaveTextContent("não foi possível ler");
    expect(screen.getByTestId("voice-calls")).toHaveTextContent("não foi possível ler");
    expect(screen.getByTestId("voice-stopped")).toHaveTextContent("não foi possível ler");
  });

  it("without data, says the panel could not be read", () => {
    render(<VoicePanel data={null} />);
    expect(screen.getByTestId("voice-unavailable")).toHaveTextContent(
      "Não foi possível ler as chamadas de voz.",
    );
  });
});
