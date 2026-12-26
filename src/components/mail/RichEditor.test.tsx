import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Editor } from "@tiptap/react";
import { describe, expect, it, vi } from "vitest";

import { RichEditor, safeLinkHref } from "./RichEditor";

describe("safeLinkHref", () => {
  it("keeps http(s), turns an address into mailto, adds https to a bare host, refuses the rest", () => {
    expect(safeLinkHref("https://example.com")).toBe("https://example.com/");
    expect(safeLinkHref("example.com/x")).toBe("https://example.com/x");
    expect(safeLinkHref("tomas@fennimoor.example")).toBe("mailto:tomas@fennimoor.example");
    expect(safeLinkHref("javascript:alert(1)")).toBeNull();
    expect(safeLinkHref("  ")).toBeNull();
  });
});

describe("RichEditor (ADR-0028 D1)", () => {
  it("has the toolbar: font, size, bold, italic, underline, strike, lists, quote, link, clear", async () => {
    render(<RichEditor label="Mensagem" onChange={() => {}} />);
    const bar = await screen.findByRole("toolbar", { name: "Formatação: Mensagem" });
    for (const name of [
      "Negrito",
      "Itálico",
      "Sublinhado",
      "Riscado",
      "Lista",
      "Lista numerada",
      "Citação",
      "Ligação",
      "Limpar formatação",
    ]) {
      expect(bar).toContainElement(screen.getByRole("button", { name }));
    }
    expect(screen.getByLabelText("Letra")).toHaveDisplayValue("Letra predefinida");
    expect(screen.getByLabelText("Tamanho")).toHaveDisplayValue("Normal");
  });

  it("applies bold and a font to the selection and reports the HTML", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    let editor: Editor | null = null;
    render(
      <RichEditor
        label="Mensagem"
        initialHtml="<p>Olá Tomas</p>"
        onChange={onChange}
        onReady={(e) => (editor = e)}
      />,
    );
    await waitFor(() => expect(editor).not.toBeNull());
    act(() => {
      editor!.commands.selectAll();
    });
    await user.click(screen.getByRole("button", { name: "Negrito" }));
    await user.selectOptions(screen.getByLabelText("Letra"), "Georgia");
    const html = onChange.mock.calls.at(-1)?.[0] as string;
    expect(html).toContain("<strong>");
    expect(html).toContain("font-family: Georgia, serif");
  });
});
