import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { MetaGroup, MetaText } from "./MetaText";
import { PageContainer } from "./PageContainer";
import { PageHeader } from "./PageHeader";
import { SectionLabel } from "./SectionLabel";

describe("PageContainer", () => {
  it("uses the page width by default and the reading width when narrow", () => {
    render(
      <>
        <PageContainer data-testid="page">a</PageContainer>
        <PageContainer data-testid="prose" width="narrow" as="article">
          b
        </PageContainer>
      </>,
    );
    expect(screen.getByTestId("page")).toHaveClass("max-w-page", "safe-x", "mx-auto");
    expect(screen.getByTestId("page").tagName).toBe("DIV");
    expect(screen.getByTestId("prose")).toHaveClass("max-w-reading");
    expect(screen.getByTestId("prose").tagName).toBe("ARTICLE");
  });
});

describe("PageHeader", () => {
  it("renders the title as the page's h1, with no eyebrow above it", () => {
    const { container } = render(
      <PageHeader
        title="Atividade"
        description="O que mudou no quadro."
        actions={<a href="/analytics">Analítica</a>}
      />,
    );
    const heading = screen.getByRole("heading", { level: 1, name: "Atividade" });
    expect(heading).toBeInTheDocument();
    // Nothing comes before the title inside its block.
    expect(heading.previousElementSibling).toBeNull();
    expect(container).toHaveTextContent("O que mudou no quadro.");
    expect(screen.getByRole("link", { name: "Analítica" })).toBeInTheDocument();
    expect(container.querySelector(".uppercase")).toBeNull();
  });

  it("leaves out the description and actions when absent", () => {
    const { container } = render(<PageHeader title="Manual" />);
    expect(container.querySelectorAll("p")).toHaveLength(0);
  });
});

describe("SectionLabel", () => {
  it("is a heading with the label utility, sentence case, no capitals", () => {
    render(<SectionLabel>Executores</SectionLabel>);
    const label = screen.getByRole("heading", { level: 2, name: "Executores" });
    expect(label).toHaveClass("label");
    expect(label).not.toHaveClass("uppercase");
    expect(label).not.toHaveClass("font-mono");
  });

  it("takes another element", () => {
    render(<SectionLabel as="h3">Subtarefas</SectionLabel>);
    expect(screen.getByRole("heading", { level: 3, name: "Subtarefas" })).toBeInTheDocument();
  });
});

describe("MetaText / MetaGroup", () => {
  it("is plain muted text, not a pill", () => {
    render(<MetaText label="de">Alex</MetaText>);
    const meta = screen.getByText("Alex").parentElement!;
    // The lead word and the value are two words to a screen reader, not "deAlex".
    expect(meta.textContent).toBe("de Alex");
    expect(meta).toHaveClass("text-text-muted", "text-data");
    expect(meta).not.toHaveClass("border");
    expect(meta).not.toHaveClass("rounded-full");
  });

  it("uses mono only when asked (ids, prefixes)", () => {
    render(<MetaText mono>gsk_1a2b</MetaText>);
    expect(screen.getByText("gsk_1a2b")).toHaveClass("font-mono");
  });

  it("spaces items instead of joining them with middle dots", () => {
    const { container } = render(
      <MetaGroup>
        <MetaText label="de">Alex</MetaText>
        <span>13 nov, 13:05</span>
      </MetaGroup>,
    );
    expect(container.textContent).not.toContain("·");
    expect(container.firstElementChild).toHaveClass("flex-wrap", "gap-x-3");
    // The gap is visual only: the pieces are separate words in the text a screen reader reads.
    expect(container.textContent).toBe("de Alex 13 nov, 13:05");
  });
});
