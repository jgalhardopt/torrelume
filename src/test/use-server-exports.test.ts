import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Regression guard: a `"use server"` module
 * may only export async functions. `export const x = {...}` in such a file makes
 * every Server Action in the module fail at request time (Next error
 * invalid-use-server-value), which the type checker does not catch.
 */
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

describe('"use server" modules', () => {
  const files = walk(join(process.cwd(), "src")).filter((f) =>
    /^\s*["']use server["'];?/.test(readFileSync(f, "utf8")),
  );

  it("exist (sanity)", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    it(`${file.replace(process.cwd() + "/", "")} exports only async functions`, () => {
      const src = readFileSync(file, "utf8");
      const bad = src
        .split("\n")
        .filter((l) => /^export\s+(const|let|var|class|default\s+(?!async))/.test(l))
        .filter((l) => !/^export\s+const\s+\w+\s*=\s*async\b/.test(l));
      expect(bad).toEqual([]);
    });
  }
});
