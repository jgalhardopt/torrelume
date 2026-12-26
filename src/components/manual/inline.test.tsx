import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Inline, tickKind } from "./inline";

/** ADR-0022 D2: mono only for keys, code and figures. */
describe("tickKind", () => {
  it.each([
    "Novo projeto",
    "Ver tudo",
    "Mais",
    "Pesquisar «…» em tudo",
    "Definições → Chaves de API",
    "Mais filtros (n)",
    "Foco: <nome> ✕",
    "n selecionada(s)",
    "crítico",
    "＋ Novo mandato",
    "HITL n",
    "PARAR",
  ])("a label of the app: %s", (text) => {
    expect(tickKind(text)).toBe("ui");
  });

  it.each([
    "?tag=",
    "/?view=list",
    "agent:read",
    "gsk_…",
    "TORRELUME_KEY",
    "X-Agent-Name",
    "Referer",
    "POST /api/webhooks/ingest",
    "sudo torrelume-kill",
    "npm run setup",
    "ssh -t home-server sudo torrelume-admin-code",
    "200 { replayed: true }",
    "Authorization: Bearer ${TORRELUME_KEY}",
    "critical",
    "app.example.com",
    "!!",
    "~",
    "23:00–08:00",
    "2/3",
  ])("code or figures: %s", (text) => {
    expect(tickKind(text)).toBe("code");
  });

  it.each(["⌘K", "Ctrl+K", "Esc", "Enter", "v", "0", "?", "↑ ↓"])("a key: %s", (text) => {
    expect(tickKind(text)).toBe("key");
  });

  it("draws a label in the sans face and code in the mono one", () => {
    const { container } = render(
      <Inline text="Carrega em `Novo projeto` ou abre `?tag=`." prefix="t" />,
    );
    expect(container.querySelector(".manual__ui")).toHaveTextContent("Novo projeto");
    expect(container.querySelector("code.manual__code")).toHaveTextContent("?tag=");
  });

  it("links to a section of the manual from anywhere, and to the pages of the app", () => {
    render(<Inline text="Vê [Mandatos](#mandates), em [Definições](/settings)." prefix="t" />);
    expect(screen.getByRole("link", { name: "Mandatos" })).toHaveAttribute(
      "href",
      "/manual#mandates",
    );
    expect(screen.getByRole("link", { name: "Definições" })).toHaveAttribute("href", "/settings");
  });

  it("leaves any other address as text", () => {
    const { container } = render(
      <Inline text="[a](https://x.example) [b](javascript:alert(1))" prefix="t" />,
    );
    expect(container.querySelector("a")).toBeNull();
  });
});
