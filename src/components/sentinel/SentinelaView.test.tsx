/**
 * The whole Sentinela page over fixture data: every section renders, the meters say what
 * they mean (the soft period, the window limits), and a failed read is said out loud.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
}));
// The default bundle points at the real Server Actions (Supabase, next/headers); the page tests
// pass their own, so the module is stubbed.
vi.mock("./actions", () => ({ SENTINELA_ACTIONS: {} }));

const { SentinelaView } = await import("./SentinelaView");
const { FIXTURE_ACTIONS, FIXTURE_NOW, FIXTURE_PAGE, FIXTURE_TEMPLATES } =
  await import("./fixtures");
const { parseSentinelaOverview } = await import("@/lib/sentinel/overview");

describe("SentinelaView", () => {
  it("renders the kill switch, health, both meters, mandates, events and sessions", () => {
    render(<SentinelaView data={FIXTURE_PAGE} actions={FIXTURE_ACTIONS} />);

    expect(screen.getByRole("heading", { level: 1, name: "Sentinela" })).toBeInTheDocument();
    expect(screen.getByTestId("kill-switch-open")).toHaveTextContent("Parar tudo");
    expect(screen.getByTestId("resume-mac")).toHaveTextContent("(1)");

    const beats = screen.getAllByTestId("heartbeat");
    expect(beats.map((b) => b.dataset.ok)).toEqual(["1", "1", "0"]);
    expect(beats[2]).toHaveTextContent("gateway por instalar");
    expect(screen.getByTestId("gateway-config")).toHaveTextContent("não instalado");

    expect(screen.getByTestId("soft-period")).toHaveTextContent("Medição nas primeiras 2 semanas");
    expect(screen.getByTestId("spend-today-label")).toHaveTextContent("Hoje (UTC)");
    expect(screen.getByTestId("spend-month-label")).toHaveTextContent("Este mês (UTC)");
    expect(screen.getByTestId("spend-today")).toHaveTextContent("4,84 €");
    expect(screen.getByTestId("spend-month")).toHaveTextContent("34,51 €");

    const fiveHours = screen.getByTestId("window-5h");
    expect(fiveHours).toHaveTextContent("63 %");
    expect(fiveHours).toHaveTextContent("automação pára aos 70 %");
    expect(within(fiveHours).getByRole("meter")).toHaveAttribute("aria-valuenow", "63");

    expect(screen.getAllByTestId("mandate-row")).toHaveLength(4);
    expect(screen.getAllByTestId("event-row")).toHaveLength(3);
    expect(screen.getAllByTestId("session-row")).toHaveLength(2);
  });

  it("says a failed read instead of showing zeros", () => {
    render(
      <SentinelaView
        data={{
          ...FIXTURE_PAGE,
          overview: null,
          errors: ["Não foi possível ler os gastos e os sinais de vida."],
        }}
        actions={FIXTURE_ACTIONS}
      />,
    );
    expect(screen.getByTestId("sentinela-errors")).toHaveTextContent(
      "Não foi possível ler os gastos",
    );
    expect(screen.getByText("Sem dados de gasto (a leitura falhou).")).toBeInTheDocument();
    expect(screen.getAllByTestId("heartbeat").every((b) => b.dataset.ok === "0")).toBe(true);
    expect(screen.getByTestId("health-panel")).toHaveTextContent(
      "Não foi possível ler os sinais de vida.",
    );
    // Not known is not "never set up": only the gateway, which the app knows about, is called missing.
    expect(screen.getByTestId("health-panel")).not.toHaveTextContent("A sentinela e o gateway");
    expect(screen.getByTestId("health-panel")).not.toHaveTextContent("Por configurar");
    expect(screen.getByTestId("subscription-empty")).toBeInTheDocument();
  });

  it("an install that never set up the sentinel or the gateway: no alarm, no red, and where to read", async () => {
    const fresh = {
      ...FIXTURE_PAGE,
      // What sentinela_overview() answers on an empty database.
      overview: parseSentinelaOverview(
        { spend: {}, subscription: null, heartbeats: [] },
        new Date(FIXTURE_NOW),
      ),
      mandates: [],
      openEvents: [],
      resolvedEvents: [],
      sessions: [],
      pricedModels: [],
      gatewayConfigured: false,
      killCommand: null,
      globalKeys: { live: 0, suspended: 0 },
      templates: FIXTURE_TEMPLATES,
    };
    const voice = {
      monthFrom: "2026-10-31T00:00:00.000Z",
      monthTo: "2026-11-30T00:00:00.000Z",
      monthEur: 0,
      callsThisMonth: 0,
      daySeconds: 0,
      openCall: false,
      limits: { maxMinutes: 30, dayMinutes: 120, monthEur: 30 },
      stopped: false,
      configured: false,
    };
    render(<SentinelaView data={fresh} actions={FIXTURE_ACTIONS} voice={voice} />);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    for (const panel of document.querySelectorAll("section")) {
      expect(panel.outerHTML).not.toMatch(/terracotta|orange/);
    }
    expect(screen.getAllByTestId("heartbeat").map((b) => b.dataset.state)).toEqual([
      "unset",
      "unset",
      "unset",
    ]);
    expect(screen.getByTestId("health-panel")).not.toHaveTextContent(
      /sem sinal|nunca bateu|Alerta/,
    );
    expect(screen.getByTestId("health-optional")).toHaveTextContent(
      "docs/self-hosting.md#sentinel",
    );
    expect(screen.queryByTestId("soft-period")).not.toBeInTheDocument();
    expect(screen.getByTestId("events-empty")).toHaveTextContent(/^Nenhum evento aberto\.$/);
    expect(screen.getByTestId("voice-stopped")).toHaveTextContent("A voz está por configurar");

    // The kill switch and the mandates are there and work.
    expect(screen.getByTestId("kill-switch-open")).toBeEnabled();
    const user = userEvent.setup();
    await user.click(screen.getByTestId("mandate-new"));
    expect(screen.getByTestId("template-builder")).toBeDisabled();
    expect(screen.getByTestId("gateway-needed")).toHaveTextContent("docs/self-hosting.md#sentinel");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await user.click(screen.getByTestId("template-mac_sessions"));
    expect(screen.getByTestId("mandate-agent")).toBeEnabled();
  });

  it("no cap set: the month shows no meter and says so; hard mode drops the soft badge", () => {
    const overview = {
      ...FIXTURE_PAGE.overview!,
      caps: { monthTotalEur: null, mode: "hard" as const, softUntil: null },
    };
    render(<SentinelaView data={{ ...FIXTURE_PAGE, overview }} actions={FIXTURE_ACTIONS} />);
    expect(screen.queryByTestId("soft-period")).not.toBeInTheDocument();
    expect(screen.getByText("sem limite mensal definido")).toBeInTheDocument();
  });

  it("shows the Voz panel when the page passes it, and hides it when absent", () => {
    const voice = {
      monthFrom: "2026-11-30T23:00:00.000Z",
      monthTo: "2026-12-31T23:00:00.000Z",
      monthEur: 1.5,
      callsThisMonth: 3,
      daySeconds: 600,
      openCall: false,
      limits: { maxMinutes: 30, dayMinutes: 120, monthEur: 30 },
      stopped: false,
    };
    const { unmount } = render(
      <SentinelaView data={FIXTURE_PAGE} actions={FIXTURE_ACTIONS} voice={voice} />,
    );
    expect(screen.getByTestId("voice-panel")).toHaveTextContent("1,50 € de 30,00 €");
    unmount();
    render(<SentinelaView data={FIXTURE_PAGE} actions={FIXTURE_ACTIONS} />);
    expect(screen.queryByTestId("voice-panel")).not.toBeInTheDocument();
  });
});
