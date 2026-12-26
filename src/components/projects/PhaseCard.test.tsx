/**
 * The phase on the project card: chip in pt-PT, "onde estamos / próximo", who moved it,
 * the owner's change with a note, and the history with evidence links.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/actions/project-phase", () => ({ setProjectPhase: vi.fn(), listPhaseHistory: vi.fn() }));

const { PhaseCard } = await import("./PhaseCard");

const PROJECT = "11111111-0000-4000-8000-000000000001";

function setup(over: Partial<Parameters<typeof PhaseCard>[0]> = {}) {
  const onSave = vi.fn(async (input: { projectId: string; phase: string; note: string }) => ({
    ok: true as const,
    state: {
      phase: input.phase as "launch",
      phase_note: input.note || null,
      phase_updated_at: "2026-11-10T19:40:00.000Z",
      phase_updated_by: "owner",
    },
  }));
  const loadHistory = vi.fn(async () => ({
    ok: true as const,
    history: [
      {
        id: 1,
        project_id: PROJECT,
        from_phase: "build" as const,
        to_phase: "review" as const,
        note: "primeira parte pronta",
        evidence_url: "https://github.com/example/torrelume/pull/20",
        actor: "agent:reviewer-sonnet",
        mandate_id: null,
        changed_at: "2026-11-10T18:00:00.000Z",
      },
    ],
  }));
  render(
    <PhaseCard
      projectId={PROJECT}
      phase="review"
      phaseNote="a rever a segurança"
      phaseUpdatedAt="2026-11-10T18:00:00.000Z"
      phaseUpdatedBy="agent:reviewer-sonnet"
      onSave={onSave as never}
      loadHistory={loadHistory as never}
      {...over}
    />,
  );
  return { onSave, loadHistory };
}

describe("PhaseCard", () => {
  // Phase words are sentence case on screen ("Revisão", not "revisão").
  it("shows the phase in Portuguese, the note and who moved it", () => {
    setup();
    expect(screen.getByTestId("phase-chip")).toHaveTextContent("Revisão");
    expect(screen.getByTestId("phase-note")).toHaveTextContent("a rever a segurança");
    expect(screen.getByTestId("phase-updated")).toHaveTextContent("Agente reviewer-sonnet");
  });

  it("a paused project reads 'pausado'; no note asks for one", () => {
    setup({ phase: "paused", phaseNote: null, phaseUpdatedAt: null, phaseUpdatedBy: null });
    expect(screen.getByTestId("phase-chip")).toHaveTextContent("Pausado");
    expect(screen.getByText(/Sem nota/)).toBeInTheDocument();
    expect(screen.queryByTestId("phase-updated")).not.toBeInTheDocument();
  });

  it("Alex changes the phase with a note; the card shows what was saved, as Alex", async () => {
    const user = userEvent.setup();
    const { onSave } = setup();
    await user.click(screen.getByTestId("phase-edit"));
    const select = screen.getByTestId("phase-select");
    expect(
      within(select)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual([
      "Ideia",
      "Descoberta",
      "Proposta",
      "Construção",
      "Revisão",
      "Lançamento",
      "Manutenção",
      "Pausado",
    ]);
    await user.selectOptions(select, "launch");
    const note = screen.getByTestId("phase-note-input");
    await user.clear(note);
    await user.type(note, "no ar; a seguir medir");
    await user.click(screen.getByTestId("phase-save"));

    expect(onSave).toHaveBeenCalledWith({
      projectId: PROJECT,
      phase: "launch",
      note: "no ar; a seguir medir",
    });
    expect(await screen.findByTestId("phase-chip")).toHaveTextContent("Lançamento");
    expect(screen.getByTestId("phase-note")).toHaveTextContent("no ar; a seguir medir");
    expect(screen.getByTestId("phase-updated")).toHaveTextContent("Alex");
  });

  it("a refused save keeps the editor open with the message", async () => {
    const user = userEvent.setup();
    setup({
      onSave: vi.fn(async () => ({
        ok: false as const,
        error: { code: "internal_error" as const, message: "Não foi possível guardar a fase." },
      })) as never,
    });
    await user.click(screen.getByTestId("phase-edit"));
    await user.click(screen.getByTestId("phase-save"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível guardar a fase.");
    expect(screen.getByTestId("phase-editor")).toBeInTheDocument();
  });

  it("loads the history on demand: from → to, the agent, the note and the https evidence link", async () => {
    const user = userEvent.setup();
    const { loadHistory } = setup();
    expect(loadHistory).not.toHaveBeenCalled();
    await user.click(screen.getByTestId("phase-history-toggle"));
    const history = await screen.findByTestId("phase-history");
    expect(loadHistory).toHaveBeenCalledWith(PROJECT);
    expect(history).toHaveTextContent("Construção");
    expect(history).toHaveTextContent("Agente reviewer-sonnet");
    expect(history).toHaveTextContent("primeira parte pronta");
    const link = within(history).getByRole("link");
    expect(link).toHaveAttribute("href", "https://github.com/example/torrelume/pull/20");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });
});
