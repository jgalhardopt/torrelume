import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Markdown, parseBlocks, renderInline } from "./inline";

describe("parseBlocks", () => {
  it("splits headings, lists and paragraphs", () => {
    const blocks = parseBlocks("# Título\n\nlinha um\nlinha dois\n\n- a\n- b\n");

    expect(blocks).toEqual([
      { kind: "heading", level: 1, text: "Título" },
      { kind: "paragraph", lines: ["linha um", "linha dois"] },
      { kind: "list", items: ["a", "b"] },
    ]);
  });

  it("returns nothing for empty or whitespace-only input", () => {
    expect(parseBlocks("")).toEqual([]);
    expect(parseBlocks("   \n\n  ")).toEqual([]);
  });
});

describe("Markdown", () => {
  it("renders bold, italic and inline code", () => {
    render(<Markdown source="**forte** e *suave* e `codigo`" />);

    expect(screen.getByText("forte").tagName).toBe("STRONG");
    expect(screen.getByText("suave").tagName).toBe("EM");
    expect(screen.getByText("codigo").tagName).toBe("CODE");
  });

  it("links http(s) targets only", () => {
    render(<Markdown source="[docs](https://torrelume.example/docs)" />);

    const link = screen.getByRole("link", { name: "docs" });
    expect(link).toHaveAttribute("href", "https://torrelume.example/docs");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("refuses to link a javascript: url and keeps it as text", () => {
    render(<Markdown source="[clica](javascript:alert(1))" />);

    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(screen.getByTestId("markdown")).toHaveTextContent("[clica](javascript:alert(1))");
  });

  it("escapes raw HTML instead of injecting it", () => {
    const { container } = render(<Markdown source="<img src=x onerror=alert(1)>" />);

    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByTestId("markdown")).toHaveTextContent("<img src=x onerror=alert(1)>");
  });

  it("renders the empty fallback when there is nothing to show", () => {
    render(<Markdown source="" empty={<p>Sem contexto.</p>} />);

    expect(screen.getByText("Sem contexto.")).toBeInTheDocument();
    expect(screen.queryByTestId("markdown")).not.toBeInTheDocument();
  });
});

describe("reports: fences, numbered lists, tables, rules", () => {
  it("keeps a fenced block verbatim, blank lines and markup included, as text", () => {
    const { container } = render(
      <Markdown
        source={"antes\n\n```html\n<script>alert(1)</script>\n\n**não é negrito**\n```\ndepois"}
      />,
    );

    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("strong")).toBeNull();
    const code = screen.getByTestId("markdown-code");
    expect(code).toHaveTextContent("<script>alert(1)</script>");
    expect(code.textContent).toContain("**não é negrito**");
    expect(screen.getByText("depois")).toBeInTheDocument();
  });

  it("shows an unclosed fence as text instead of dropping it", () => {
    expect(parseBlocks("```\nsem fim")).toEqual([{ kind: "code", lines: ["sem fim"] }]);
  });

  it("parses numbered lists apart from bullets", () => {
    expect(parseBlocks("1. um\n2) dois\n- três")).toEqual([
      { kind: "olist", items: ["um", "dois"] },
      { kind: "list", items: ["três"] },
    ]);
  });

  it("renders a pipe table with inline formatting in cells, and refuses a fake link in one", () => {
    const { container } = render(
      <Markdown
        source={
          "| Regra | Estado |\n|---|:---:|\n| `D4` | **ok** |\n| [x](javascript:alert(1)) | <b>não</b> |"
        }
      />,
    );

    expect(screen.getByTestId("markdown-table")).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader").map((th) => th.textContent)).toEqual([
      "Regra",
      "Estado",
    ]);
    expect(screen.getByText("D4").tagName).toBe("CODE");
    expect(screen.getByText("ok").tagName).toBe("STRONG");
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(container.querySelector("b")).toBeNull();
  });

  it("a pipe line without a separator row stays a paragraph; --- is a rule", () => {
    expect(parseBlocks("| só | uma |\n\n---")).toEqual([
      { kind: "paragraph", lines: ["| só | uma |"] },
      { kind: "rule" },
    ]);
  });
});

/**
 * Guests and agents write this text, and it renders on the event loop. Each line was seconds of
 * work before; the limit is generous so a busy machine never fails it, while quadratic work on
 * these sizes takes minutes.
 */
describe("hostile input stays linear", () => {
  const N = 200_000;
  it.each([
    ["a run of [", "[".repeat(N)],
    ["unclosed links", "[a](".repeat(N / 4)],
    ["unclosed links with a pair", "[a](x[b]".repeat(N / 8)],
    ["a run of `", "`".repeat(N)],
    ["a run of *", "*".repeat(N)],
    ["a wide blank under a table row", `| a |\n${" ".repeat(N)}x`],
    ["a wide blank after a separator", `| a |\n---${" ".repeat(N)}x`],
    ["a wide blank before a line separator", `#${" ".repeat(N)}x\u2028x`],
  ])("%s", (_name, source) => {
    const started = performance.now();
    for (const block of parseBlocks(source)) {
      if (block.kind === "paragraph") block.lines.forEach((line) => renderInline(line, "k"));
      if (block.kind === "heading") renderInline(block.text, "k");
    }
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("still links an address with brackets, and a label after a stray bracket", () => {
    render(
      <Markdown source="see [list](https://example.com/?ids[]=1&ids[]=2) and [a [b](https://example.com/b)" />,
    );
    expect(screen.getByRole("link", { name: "list" })).toHaveAttribute(
      "href",
      "https://example.com/?ids[]=1&ids[]=2",
    );
    expect(screen.getByRole("link", { name: "b" })).toHaveAttribute(
      "href",
      "https://example.com/b",
    );
  });
});

describe("linkHosts", () => {
  it("writes the host a label hides, and only then", () => {
    render(
      <Markdown
        linkHosts
        source="[your invoice](https://evil.example/x?d=1) [example.com](https://example.com/a)"
      />,
    );
    expect(screen.getByTestId("markdown")).toHaveTextContent(
      "your invoice (evil.example) example.com",
    );
  });

  it("is off by default", () => {
    render(<Markdown source="[docs](https://example.com)" />);
    expect(screen.getByTestId("markdown")).toHaveTextContent(/^docs$/);
  });
});
