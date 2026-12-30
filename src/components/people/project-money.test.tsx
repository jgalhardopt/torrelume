import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AccessLevel } from "@/lib/people/presets";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const line = (id: string, kind: string, status: string, amount: number) => ({
  id,
  kind,
  status,
  label: `Line ${id}`,
  amount,
  issued_on: null,
  due_on: status === "planned" ? "2027-01-31" : null,
  paid_on: status === "paid" ? "2026-12-20" : null,
  document_url: null,
});
const money = {
  ok: true as const,
  summary: { currency: "EUR", agreed_value: 24000, note_md: "" },
  lines: [
    line("1", "income", "paid", 12000),
    line("2", "income", "planned", 12000),
    line("3", "cost", "paid", 900),
  ],
  notes: 0,
  reports: 0,
};
const nothing = { ok: true as const, summary: null, lines: [], notes: 0, reports: 0 };
const getProjectMoney = vi.fn();
const saveMoneyLine = vi.fn(async () => ({ ok: true as const }));
const deleteMoneyLine = vi.fn(async () => ({ ok: true as const }));
const saveProjectMoney = vi.fn(async () => ({ ok: true as const }));
const listNotes = vi.fn(async () => ({ ok: true as const, notes: [] }));
vi.mock("@/actions/money", () => ({
  getProjectMoney,
  saveMoneyLine,
  deleteMoneyLine,
  saveProjectMoney,
}));
vi.mock("@/actions/notes", () => ({
  listNotes,
  createNote: vi.fn(),
  updateNote: vi.fn(),
  deleteNote: vi.fn(),
}));
vi.mock("@/lib/notes/live", () => ({ subscribeProjectNotes: () => () => {} }));

const { ProjectMoney } = await import("./ProjectMoney");
const { ViewerProvider } = await import("./viewer-context");

const show = (level: AccessLevel) =>
  render(
    <ViewerProvider
      value={{
        role: "member",
        id: "ana",
        name: "Ana",
        access: {
          [PROJECT]: { lead: false, work: "none", docs: "none", clients: "none", money: level },
        },
      }}
    >
      <ProjectMoney projectId={PROJECT} />
    </ViewerProvider>,
  );
const plain = (element: HTMLElement) => element.textContent!.replace(/\s/g, " ");

beforeEach(() => {
  vi.clearAllMocks();
  getProjectMoney.mockResolvedValue(money);
});

describe("Money on a project", () => {
  it("adds up income and costs, and lets a reader change nothing", async () => {
    show("read");
    const totals = await screen.findByTestId("money-totals");
    expect(within(totals).getAllByRole("row").map(plain)).toEqual([
      "EstadoReceitaCustoDiferença",
      "previsto12 000,00 €0,00 €12 000,00 €",
      "faturado0,00 €0,00 €0,00 €",
      "pago12 000,00 €900,00 €11 100,00 €",
      "total24 000,00 €900,00 €23 100,00 €",
    ]);
    expect(plain(screen.getByTestId("project-money"))).toContain("Valor acordado: 24 000,00 €");
    expect(screen.queryAllByRole("button")).toEqual([]);
    // Nothing is filed under Money, so its notes are neither read nor listened to.
    expect(listNotes).not.toHaveBeenCalled();
  });

  it("writes a line with the amount as it was typed", async () => {
    getProjectMoney.mockResolvedValue(nothing);
    show("write");
    await userEvent.click(await screen.findByRole("button", { name: "Adicionar linha" }));
    const form = screen.getByRole("form", { name: "Nova linha" });
    const save = within(form).getByRole("button", { name: "Guardar" });
    await userEvent.type(within(form).getByLabelText("Descrição"), "Second half");
    await userEvent.type(within(form).getByLabelText("Valor"), "0");
    expect(save).toBeDisabled();
    await userEvent.clear(within(form).getByLabelText("Valor"));
    await userEvent.type(within(form).getByLabelText("Valor"), "1 234,50");
    expect(within(form).queryByLabelText("Pago em")).toBeNull();
    await userEvent.click(save);
    expect(saveMoneyLine).toHaveBeenCalledWith(
      PROJECT,
      null,
      expect.objectContaining({ label: "Second half", amount: 1234.5, kind: "income" }),
    );
    await waitFor(() => expect(getProjectMoney).toHaveBeenCalledTimes(2));
  });

  it("deletes a line only after a second click", async () => {
    show("write");
    await userEvent.click(await screen.findByRole("button", { name: "Alterar Line 3" }));
    await userEvent.click(screen.getByRole("button", { name: "Apagar" }));
    expect(deleteMoneyLine).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Apagar a linha" }));
    expect(deleteMoneyLine).toHaveBeenCalledWith("3");
  });

  it("says when it could not be read, instead of that there is nothing", async () => {
    getProjectMoney.mockResolvedValue({ ok: false, error: { code: "x", message: "down" } });
    show("read");
    expect(await screen.findByText("Não foi possível ler o dinheiro.")).toBeInTheDocument();
    expect(screen.queryByText(/Nada registado/)).toBeNull();
  });
});
