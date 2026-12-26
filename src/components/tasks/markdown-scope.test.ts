import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { MARKDOWN_SCOPE } from "./markdown-scope";

/**
 * jsdom does not apply the stylesheet, so this pins what it promises: the markdown
 * renderer's headings and table heads, inside the scope, are sentence case, untracked and sans.
 */
const css = readFileSync(
  join(process.cwd(), "src", "components", "tasks", "markdown-scope.css"),
  "utf8",
);

function block(selectorEnd: string): string {
  const start = css.indexOf(`[data-testid="markdown"]) ${selectorEnd} {`);
  expect(start).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("}", start));
}

describe("markdown scope", () => {
  it("is the class the stylesheet is written for", () => {
    expect(MARKDOWN_SCOPE).toBe("torrelume-md");
    expect(css).toContain(`.${MARKDOWN_SCOPE}[data-testid="markdown"]`);
  });

  it("resets the headings' capitals, tracking and face", () => {
    const rule = block(":is(h3, h4, h5)");
    expect(rule).toContain("text-transform: none");
    expect(rule).toContain("letter-spacing: normal");
    expect(rule).toContain("font-family: var(--font-sans)");
  });

  it("gives table heads the label style at 12 px", () => {
    const rule = block("th");
    expect(rule).toContain("text-transform: none");
    expect(rule).toContain("letter-spacing: normal");
    expect(rule).toContain("font-family: var(--font-sans)");
    expect(rule).toContain("font-size: var(--text-xs)");
  });
});
