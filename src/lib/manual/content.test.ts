import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { tickKind } from "@/components/manual/inline";
import { Constants } from "@/lib/db/types";
import { MCP_TOOLS } from "@/lib/mcp/tools";

import { loadHelpSections, loadManual, loadRawManual, manualSite } from ".";
import type { Manual, ManualBlock, ManualMap } from "./types";

/**
 * The manual's contract. The renderer trusts the format, the two languages are written by hand, and
 * the text names buttons, routes and settings of the app: these tests are what keeps all three true
 * when the app changes.
 */
const en = await loadRawManual("en");
const pt = await loadRawManual("pt");
const LANGUAGES = [
  ["en", en],
  ["pt", pt],
] as const;

/** Every string of a value, in order. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(strings);
  return [];
}
const ticks = (text: string): string[] => [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
const uiTicks = (text: string): string[] => ticks(text).filter((tick) => tickKind(tick) === "ui");
const linkTargets = (text: string): string[] =>
  [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]!);
const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{(app|owner|Owner|site)\}/g)].map((m) => m[0]);
const sorted = (items: readonly string[]): string[] => [...items].sort();

/** Prose only: a code sample is compared whole, not read for labels. */
const prose = (blocks: readonly ManualBlock[]): string[] =>
  blocks.flatMap((block) => (block.kind === "code" ? [block.label] : strings(block)));
const allBlocks = (manual: Manual): ManualBlock[] =>
  manual.sections.flatMap((section) => [...section.blocks, ...section.help]);
const allProse = (manual: Manual): string[] => [
  manual.title,
  manual.subtitle,
  ...manual.sections.flatMap((s) => [s.label, s.title, s.intro]),
  ...prose(allBlocks(manual)),
];

/**
 * A block without its words: the kind, the shape, and everything that must not differ between two
 * languages (tones, coordinates, keys, code, link targets, names to fill in).
 */
function skeleton(value: unknown): unknown {
  if (typeof value === "string") {
    return {
      code: sorted(ticks(value).filter((tick) => tickKind(tick) !== "ui")),
      labels: uiTicks(value).length,
      links: sorted(linkTargets(value)),
      names: sorted(placeholders(value)),
      empty: value.trim() === "",
    };
  }
  if (Array.isArray(value)) return value.map(skeleton);
  if (typeof value === "object" && value !== null) {
    const literal = new Set(["kind", "tone", "id", "from", "to", "keys"]);
    const isCode = (value as { kind?: unknown }).kind === "code";
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        literal.has(key) || (isCode && key === "text") ? item : skeleton(item),
      ]),
    );
  }
  return value;
}

describe("manual in both languages", () => {
  it("has the same sections, in the same order", () => {
    expect(pt.sections.map((section) => section.id)).toEqual(en.sections.map((s) => s.id));
  });

  it.each(en.sections.map((section, index) => [section.id, index] as const))(
    "%s: same blocks, code, links and names",
    (_id, index) => {
      const [a, b] = [en.sections[index]!, pt.sections[index]!];
      expect(b.blocks.map((block) => block.kind)).toEqual(a.blocks.map((block) => block.kind));
      expect(b.help.map((block) => block.kind)).toEqual(a.help.map((block) => block.kind));
      expect(skeleton(b)).toEqual(skeleton(a));
    },
  );
});

describe.each(LANGUAGES)("manual content (%s)", (_language, manual) => {
  it("has unique kebab-case ids and non-empty labels, titles, blocks and help", () => {
    const ids = manual.sections.map((section) => section.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const section of manual.sections) {
      expect(section.id).toMatch(/^[a-z][a-z0-9-]*$/);
      for (const text of [section.label, section.title, section.intro]) {
        expect(text.trim()).not.toBe("");
      }
      expect(section.blocks.length).toBeGreaterThan(0);
      expect(section.help.length).toBeGreaterThan(0);
    }
  });

  it("keeps the help excerpt shorter than its section", () => {
    for (const section of manual.sections) {
      const size = (blocks: readonly ManualBlock[]): number => strings(blocks).join("").length;
      expect(size(section.help), section.id).toBeLessThan(size(section.blocks));
    }
  });

  it("keeps every table row as wide as its head", () => {
    for (const block of allBlocks(manual)) {
      if (block.kind !== "table") continue;
      expect(block.rows.length).toBeGreaterThan(0);
      for (const row of block.rows) expect(row).toHaveLength(block.head.length);
    }
  });

  it("keeps flows and lifecycles with at least two steps", () => {
    for (const block of allBlocks(manual)) {
      if (block.kind === "flow") expect(block.steps.length).toBeGreaterThan(1);
      if (block.kind === "lifecycle") expect(block.states.length).toBeGreaterThan(1);
    }
  });

  it("has no stray markup: ticks and bold marks come in pairs", () => {
    for (const text of allProse(manual)) {
      expect((text.match(/`/g) ?? []).length % 2, text).toBe(0);
      expect((text.match(/\*\*/g) ?? []).length % 2, text).toBe(0);
    }
  });

  /**
   * The text of a public product: nothing that points to one install. Shapes, not names, because a
   * list of private names would itself be the leak.
   */
  it("names no host, address, bot or machine", () => {
    for (const text of [...allProse(manual), ...strings(allBlocks(manual))]) {
      for (const [address] of text.matchAll(/[\w.+-]+@[\w-]+\.[\w.-]+/g)) {
        expect(address).toMatch(/@example\.(com|org|net)$/);
      }
      expect(text).not.toMatch(/https?:\/\//);
      expect(text).not.toMatch(/\.ts\.net|tailscale|tailnet|\bssh\b|\bsudo\b|@\w+_?bot\b/i);
      expect(text).not.toMatch(/\b(\d{1,3}\.){3}\d{1,3}\b/);
      expect(text).not.toMatch(/\bADR-\d|\bWP-\d/);
    }
  });

  it("links only to sections and pages that exist", () => {
    const ids = new Set(manual.sections.map((section) => section.id));
    for (const target of allProse(manual).flatMap(linkTargets)) {
      if (target.startsWith("#")) expect(ids, target).toContain(target.slice(1));
      else expect(pageExists(target), target).toBe(true);
    }
  });
});

/* ------------------------------------------------------------------ the app */

const APP = join(process.cwd(), "src/app");

/** `/sala`, `/?view=list` → is there a page? Route groups such as `(admin)` are not in the URL. */
function pageExists(target: string): boolean {
  const path = target.split("?")[0]!.replace(/^\//, "");
  return ["", "(app)", "(app)/(admin)", "(auth)"].some((group) =>
    existsSync(join(APP, group, path, "page.tsx")),
  );
}

/** `/api/agent/tasks/<id>/comment` → the source of its route handler, or null. */
function routeSource(path: string): string | null {
  let dir = APP;
  for (const part of path.split("/").filter(Boolean)) {
    const next = part.startsWith("<")
      ? readdirSync(dir).find((name) => name.startsWith("["))
      : part;
    if (next === undefined) return null;
    dir = join(dir, next);
    if (!existsSync(dir)) return null;
  }
  const file = join(dir, "route.ts");
  return existsSync(file) ? readFileSync(file, "utf8") : null;
}

describe("what the manual says about the app", () => {
  /** Portuguese comes with it: the two texts name the same code (tested above). */
  const code = allProse(en)
    .flatMap(ticks)
    .filter((tick) => tickKind(tick) !== "ui");

  it("names API routes that exist, with their method", () => {
    const routes = code.filter((tick) => /^((GET|POST|PATCH|DELETE) )?\/api\/[^…]+$/.test(tick));
    expect(routes.length).toBeGreaterThan(15);
    for (const route of routes) {
      const [path, method] = route.split(" ").reverse() as [string, string?];
      const source = routeSource(path.replace("{site}", ""));
      expect(source, route).not.toBeNull();
      if (method !== undefined) {
        expect(source!, route).toMatch(
          new RegExp(`export (const|async function|function) ${method}\\b`),
        );
      }
    }
  });

  it("names settings the server reads", () => {
    const names = new Set(code.filter((tick) => /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(tick)));
    names.delete("TORRELUME_KEY"); // read by the agent, not by the app
    expect(names.size).toBeGreaterThan(15);
    const source = readTree(join(process.cwd(), "src"));
    for (const name of names) expect(source.includes(name), name).toBe(true);
  });

  it("lists every MCP tool with its capability, and every mandate capability", () => {
    const table = (id: string): string =>
      strings(en.sections.find((section) => section.id === id)!.blocks).join("\n");
    for (const tool of MCP_TOOLS) {
      expect(table("mcp")).toContain(`\`${tool.name}\``);
      expect(table("mcp")).toContain(`\`${tool.capability}\``);
    }
    for (const capability of Constants.public.Enums.mandate_capability) {
      expect(table("mandates")).toContain(`\`${capability}\``);
    }
  });

  it("writes every control as the app does, in both languages", () => {
    const messages = loadMessages();
    const wrong: string[] = [];
    const [source, translated] = [allProse(en), allProse(pt)];
    expect(translated).toHaveLength(source.length);
    source.forEach((text, index) => {
      const portuguese = uiTicks(translated[index]!);
      for (const label of uiTicks(text)) {
        const allowed = translations(label, messages);
        if (allowed.length === 0) wrong.push(`not in the app: ${label}`);
        else if (!allowed.some((candidate) => portuguese.includes(candidate))) {
          wrong.push(`${label}: expected ${allowed.join(" or ")}, got ${portuguese.join(", ")}`);
        }
      }
    });
    expect([...new Set(wrong)]).toEqual([]);
  });
});

function readTree(dir: string): string {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) return entry.name === "manual" ? [] : [readTree(path)];
      return /(?<!\.test)\.tsx?$/.test(entry.name) ? [readFileSync(path, "utf8")] : [];
    })
    .join("\n");
}

/** Labels that are the same in every language, so they have no message. */
const UNTRANSLATED = new Set(["HITL"]);

function loadMessages(): (readonly [string, string])[] {
  const dir = join(process.cwd(), "src/i18n/messages");
  return readdirSync(dir)
    .filter((name) => name.endsWith(".pt.json"))
    .flatMap((name) =>
      Object.entries(JSON.parse(readFileSync(join(dir, name), "utf8")) as Record<string, string>),
    )
    .map(([key, value]) => [key.replace(/\|[^|]*$/, ""), value] as const);
}

/** `Done (n)` stands for the message `Done ({count})`: a lone n is a figure the app fills in. */
const withFigure = (message: string): string => message.replace(/\{\w+\}/g, "n");

function translations(label: string, messages: readonly (readonly [string, string])[]): string[] {
  if (UNTRANSLATED.has(label)) return [label];
  return messages
    .filter(([source]) => source === label || withFigure(source) === label)
    .map(([source, value]) => (source === label ? value : withFigure(value)));
}

/* ------------------------------------------------------------------ the map */

describe.each(LANGUAGES)("the map (%s)", (_language, manual) => {
  const maps = allBlocks(manual).filter((block): block is ManualMap => block.kind === "map");

  it("keeps every arrow between boxes that exist, inside the drawing", () => {
    expect(maps.length).toBeGreaterThan(0);
    for (const map of maps) {
      const ids = map.nodes.map((node) => node.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const box of [...map.nodes, ...map.zones]) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.x + box.w).toBeLessThanOrEqual(map.width);
        expect(box.y + box.h).toBeLessThanOrEqual(map.height);
      }
      for (const edge of map.edges) {
        expect(ids).toContain(edge.from);
        expect(ids).toContain(edge.to);
        expect(edge.from).not.toBe(edge.to);
        expect(edge.text.trim()).not.toBe("");
        if (edge.labelAt !== undefined) {
          expect(edge.labelAt).toBeGreaterThan(0);
          expect(edge.labelAt).toBeLessThan(1);
        }
        for (const [x, y] of edge.via ?? []) {
          expect(x).toBeGreaterThanOrEqual(0);
          expect(x).toBeLessThanOrEqual(map.width);
          expect(y).toBeGreaterThanOrEqual(0);
          expect(y).toBeLessThanOrEqual(map.height);
        }
      }
    }
  });

  /** SVG text does not wrap: about 6.5 units a character at 12 px, 12 units of margin each side. */
  it("keeps the words inside their boxes", () => {
    for (const map of maps) {
      for (const node of map.nodes) {
        for (const line of node.sub ?? []) {
          expect(line.length * 6.5 + 24, `${node.id}: ${line}`).toBeLessThanOrEqual(node.w);
        }
      }
    }
  });
});

/* --------------------------------------------------------------- the loader */

describe("loading the manual", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("fills in this install's address and name, code samples included", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://tasks.example.com/");
    const manual = await loadManual();
    const samples = allBlocks(manual).filter((block) => block.kind === "code");
    expect(strings(samples).join("\n")).toContain("https://tasks.example.com/api/mcp");
    expect(strings(manual).filter((text) => placeholders(text).length > 0)).toEqual([]);
    expect(manual.sections[0]!.title).toContain("Torrelume");
  });

  it("leaves the variables of a sample alone", async () => {
    const text = strings(await loadManual()).join("\n");
    expect(text).toContain("Bearer ${TORRELUME_KEY}");
    expect(text).toContain("{env:TORRELUME_KEY}");
  });

  it("follows the instance's language", async () => {
    expect((await loadManual()).subtitle).not.toBe((await loadRawManual("en")).subtitle);
    document.documentElement.setAttribute("lang", "en");
    try {
      expect((await loadManual()).sections[1]!.title).toBe(en.sections[1]!.title);
    } finally {
      document.documentElement.setAttribute("lang", "pt-PT");
    }
  });

  it("falls back to the development server when the address is missing or not a URL", () => {
    expect(manualSite("")).toBe("http://localhost:3000");
    expect(manualSite("tasks.example.com")).toBe("http://localhost:3000");
    expect(manualSite('https://x.example"; rm -rf ~')).toBe("http://localhost:3000");
    expect(manualSite(" http://10.0.0.5:3000/ ")).toBe("http://10.0.0.5:3000");
  });

  it("gives the help dialog the short form of every section", async () => {
    const help = await loadHelpSections();
    expect(help.map((section) => section.id)).toEqual(en.sections.map((section) => section.id));
    expect(help.every((section) => section.blocks.length > 0)).toBe(true);
  });
});
