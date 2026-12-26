import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { formatDate } from "@/lib/format";
import { loadManual, MANUAL_UPDATED_AT } from "@/lib/manual";
import { ManualView } from "./ManualView";

const manual = await loadManual();
const renderManual = () =>
  render(
    <ManualView manual={manual} site="https://tasks.example.com" updatedAt={MANUAL_UPDATED_AT} />,
  );

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ManualView", () => {
  it("renders every section as a heading, with an anchor for the index", () => {
    renderManual();

    expect(screen.getByRole("heading", { level: 1, name: manual.title })).toBeInTheDocument();
    for (const section of manual.sections) {
      expect(screen.getByRole("heading", { level: 2, name: section.title })).toBeInTheDocument();
      expect(document.getElementById(section.id)).not.toBeNull();
    }
    // The whole manual in one render: over 5 s when other jobs hold the machine.
  }, 20_000);

  /** "Atualizado a 14 nov 2026", the app's date format, with the ISO date on `<time>`. */
  it("dates the revision in the app's format, not ISO", () => {
    const { container } = renderManual();

    const time = container.querySelector(".manual__meta time");
    expect(time).not.toBeNull();
    expect(time).toHaveAttribute("datetime", MANUAL_UPDATED_AT);
    expect(time).toHaveTextContent(formatDate(MANUAL_UPDATED_AT));
    expect(time!.textContent).not.toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  /** The index links take the kit's control height (32 px; 44 px under a finger). */
  it("gives every index link the control height", () => {
    renderManual();

    const index = screen.getByRole("navigation", { name: "Índice do manual" });
    const links = index.querySelectorAll("a");
    expect(links).toHaveLength(manual.sections.length);
    for (const link of links) expect(link).toHaveClass("control-sm");
  });

  it("prints through the browser dialog (also the save-as-PDF path)", async () => {
    const print = vi.fn();
    vi.stubGlobal("print", print);
    const user = userEvent.setup();
    renderManual();

    const buttons = screen.getAllByTestId("manual-print");
    expect(buttons.length).toBeGreaterThan(0);
    await user.click(buttons[0]!);

    expect(print).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("renders the infographic blocks, not only prose", () => {
    renderManual();

    // Legend swatch + flow step + lifecycle state + keyboard cap.
    expect(screen.getAllByText("Terracota").length).toBeGreaterThan(0);
    expect(screen.getByText("De uma tarefa urgente ao teu telemóvel")).toBeInTheDocument();
    expect(screen.getByText("O ciclo de vida de uma tarefa")).toBeInTheDocument();
    expect(screen.getAllByText("v").length).toBeGreaterThan(0);
  });

  it("says which install a printed copy came from", () => {
    const { container } = renderManual();
    expect(container.querySelector("footer")).toHaveTextContent(
      "Torrelume, em https://tasks.example.com",
    );
  });
});
