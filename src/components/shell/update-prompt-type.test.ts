import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `UpdatePrompt.tsx` keeps its 11 px mono capitals. On the control room's pages, shell.css overrides them, only where the top bar
 * is. jsdom applies no stylesheet, so this pins the rule's scope and what it sets.
 */
const css = readFileSync(join(process.cwd(), "src", "components", "shell", "shell.css"), "utf8");

describe("update prompt type on the control room's pages", () => {
  it("is scoped to pages with the top bar, and sets the kit's label type", () => {
    const start = css.indexOf(":root:has(.torrelume-topbar) .torrelume-update__card > span,");
    expect(start).toBeGreaterThan(-1);
    const rule = css.slice(start, css.indexOf("}", start));
    expect(rule).toContain(":root:has(.torrelume-topbar) .torrelume-update__action");
    expect(rule).toContain(":root:has(.torrelume-topbar) .torrelume-update__later");
    expect(rule).toContain("font-family: var(--font-sans)");
    expect(rule).toContain("font-size: var(--text-xs)");
    expect(rule).toContain("letter-spacing: normal");
    expect(rule).toContain("text-transform: none");
  });
});
