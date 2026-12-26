import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BORDER_BASE,
  COLOR,
  COLOR_CSS_VAR,
  HEAT_GRADIENT,
  rgbChannels,
  withAlpha,
  type ColorToken,
} from "./tokens";

/**
 * The JS copies of the colour tokens may never drift from `globals.css`.
 * The test reads the stylesheet's first declaration of each custom property (the `@theme`
 * block) and compares values, normalised (lower case, single spaces).
 */
const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");

function token(name: string): string {
  const match = new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(css);
  if (match === null) throw new Error(`globals.css declares no ${name}`);
  return (match[1] as string).trim().toLowerCase().replace(/\s+/g, " ");
}

describe("theme tokens", () => {
  it.each(Object.keys(COLOR) as ColorToken[])("%s is the value of its CSS token", (key) => {
    expect(COLOR[key]).toBe(token(COLOR_CSS_VAR[key]));
  });

  it("the heat gradient is --gradient-heat", () => {
    expect(HEAT_GRADIENT.toLowerCase()).toBe(token("--gradient-heat"));
  });

  it("the border base is the colour --color-border and --color-surface are drawn in", () => {
    const [r, g, b] = rgbChannels(BORDER_BASE);
    for (const name of ["--color-border", "--color-surface"]) {
      expect(token(name)).toMatch(new RegExp(`^rgb\\(${r} ${g} ${b} / [0-9.]+\\)$`));
    }
  });

  it("writes a token at an opacity as rgb(r g b / a)", () => {
    expect(withAlpha(COLOR.teal, 0.4)).toBe("rgb(7 231 204 / 0.4)");
    expect(withAlpha(COLOR.bgElev, 0.72)).toBe("rgb(10 10 10 / 0.72)");
    expect(() => rgbChannels("teal")).toThrow();
  });

  // Nothing outside the token sources writes a colour of its own. The allowed files say
  // why in a comment at the literal: print-only paper colours, and the error page that renders
  // without the stylesheet.
  it("leaves no hex or rgb() colour literal in src outside the allowed files", () => {
    const allowed = new Set([
      "src/app/globals.css",
      "src/lib/theme/tokens.ts",
      "src/app/global-error.tsx",
      "src/components/manual/manual.css",
    ]);
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(join(process.cwd(), dir), { withFileTypes: true })) {
        const path = `${dir}/${entry.name}`;
        if (entry.isDirectory()) {
          walk(path);
        } else if (/\.(tsx?|css)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          if (allowed.has(path)) continue;
          const text = readFileSync(join(process.cwd(), path), "utf8");
          text.split("\n").forEach((line, index) => {
            // Comments may name a colour or a React error number ("#412").
            const code = line.replace(/\/\/.*$|\/\*.*?\*\/|^\s*\*.*$/g, "");
            // A 3-digit hex counts only where it is a colour: a whole string, or a CSS value.
            if (
              /#[0-9a-fA-F]{6}\b|["'`]#[0-9a-fA-F]{3}["'`]|:\s*#[0-9a-fA-F]{3}\b|\brgba?\(\s*\d/.test(
                code,
              )
            ) {
              offenders.push(`${path}:${index + 1}: ${line.trim()}`);
            }
          });
        }
      }
    };
    walk("src");
    expect(offenders).toEqual([]);
  });
});
