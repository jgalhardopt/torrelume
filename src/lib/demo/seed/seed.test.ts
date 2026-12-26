// @vitest-environment node
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  isAssignedToOwner,
  ownerAgent,
  type AssignedTask,
  type OwnerCandidate,
} from "@/lib/agents/owner";
import { buildMine, type SalaTask } from "@/lib/sala/model";
import { FOREIGN_KEYS, TABLES } from "../store/meta.generated";
import { primaryKey, UNIQUE_KEYS } from "../store/schema";
import type { Row } from "../store/types";
import { createBaseline } from "./index";

const ANCHOR = Date.UTC(2026, 5, 17, 9, 30);
const ROOT = join(__dirname, "../../../..");
const LANGUAGES = ["en", "pt"] as const;

const strings = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : typeof value === "object" && value !== null
      ? Object.values(value).flatMap(strings)
      : [];

describe.each(LANGUAGES)("the seed in %s", (language) => {
  const { tables } = createBaseline(ANCHOR, language);
  const rows = (table: string): readonly Row[] => tables[table] ?? [];

  it("links only to rows that exist", () => {
    for (const key of FOREIGN_KEYS) {
      const targets = new Set(rows(key.target).map((row) => row[key.targetColumn]));
      for (const row of rows(key.table)) {
        const value = row[key.column] ?? null;
        if (value !== null) expect(targets.has(value), `${key.name}: ${String(value)}`).toBe(true);
      }
    }
  });

  it("repeats no key", () => {
    for (const table of Object.keys(tables)) {
      for (const key of [{ columns: primaryKey(table) }, ...(UNIQUE_KEYS[table] ?? [])]) {
        const where = "where" in key ? key.where : undefined;
        const seen = rows(table)
          .filter((row) => where?.(row) ?? true)
          .filter((row) => key.columns.every((column) => row[column] !== null))
          .map((row) => JSON.stringify(key.columns.map((column) => row[column])));
        expect(new Set(seen).size, `${table} ${key.columns.join()}`).toBe(seen.length);
      }
    }
  });

  it("shows work in every state, and five questions waiting", () => {
    const states = new Set(rows("tasks").map((row) => row.status));
    expect([...states].sort()).toEqual([
      "blocked",
      "cancelled",
      "done",
      "in_progress",
      "inbox",
      "review",
      "todo",
    ]);
    expect(rows("tasks").length).toBeGreaterThanOrEqual(55);
    expect(rows("projects")).toHaveLength(10);
    expect(rows("approvals").filter((row) => row.decision === "pending")).toHaveLength(5);
    // Whatever waits for the owner has asked: the two figures of the control room agree.
    const asked = new Set(
      rows("approvals")
        .filter((row) => row.decision === "pending")
        .map((row) => row.task_id),
    );
    expect(
      rows("tasks")
        .filter((row) => row.is_ai_blocker === true)
        .every((row) => asked.has(row.id ?? null)),
    ).toBe(true);
  });

  it("knows whose work is whose", () => {
    const owner = ownerAgent(rows("agents") as unknown as OwnerCandidate[]);
    expect(owner).toMatchObject({ name: "Robin", kind: "human" });
    const mine = rows("tasks").filter((row) =>
      isAssignedToOwner(row as unknown as AssignedTask, owner!.id),
    );
    expect(mine.length).toBeGreaterThan(10);
    // The control room lists the same ones.
    const listed = buildMine(rows("tasks") as unknown as SalaTask[], [], new Date(ANCHOR));
    expect(listed.length).toBe(
      mine.filter((row) => row.status !== "done" && row.archived_at === null).length,
    );
    expect(mine.map((row) => row.title)).not.toContain(
      language === "en" ? "Draw the four empty screens" : "Desenhar os quatro ecrãs vazios",
    );
  });

  it("has nothing in the future that has already happened", () => {
    for (const [table, list] of Object.entries(tables)) {
      for (const row of list) {
        for (const name of Object.keys(TABLES[table]?.columns ?? {})) {
          if (
            !/^(created|updated|completed|started|decided|occurred|closed|sent|ended)_at$/.test(
              name,
            )
          )
            continue;
          if (row[name] === null) continue;
          expect(Date.parse(String(row[name])), `${table}.${name}`).toBeLessThanOrEqual(ANCHOR);
        }
      }
    }
  });

  it("uses only reserved addresses and no phone number", () => {
    const all = strings(tables);
    for (const text of all) {
      for (const [, host] of text.matchAll(/(?:https?:\/\/|@)([a-z0-9.-]+\.[a-z]{2,})/gi)) {
        expect(host).toMatch(/(^|\.)example\.com$/);
      }
    }
    expect(rows("contacts").every((row) => (row.phones as unknown[]).length === 0)).toBe(true);
  });

  it("has a picture for every cover and board", () => {
    for (const row of [...rows("projects"), ...rows("boards")]) {
      const path = (row.cover_thumb_path ?? row.image_thumb_path) as string;
      expect(existsSync(join(ROOT, "public/demo", path)), path).toBe(true);
    }
  });
});

describe("the seed", () => {
  it("is the same story in both languages", () => {
    const [en, pt] = LANGUAGES.map((language) => createBaseline(ANCHOR, language).tables);
    for (const table of Object.keys(en!)) expect(pt![table]).toHaveLength(en![table]!.length);
    const text = (tables: typeof en) => tables!.tasks!.map((row) => String(row.title));
    expect(text(en).filter((title, index) => title === text(pt)[index])).toEqual([]);
  });

  it("moves with the visit and stands still inside it", () => {
    const [one, again, later] = [ANCHOR, ANCHOR, ANCHOR + 86_400_000].map(
      (at) => createBaseline(at, "en").tables,
    );
    expect(again).toEqual(one);
    const start = (tables: typeof one) =>
      Date.parse(String(tables!.calendar_events![0]!.starts_at));
    expect(start(later) - start(one)).toBe(86_400_000);
  });

  it("keeps wall-clock times across a change of clocks", () => {
    // Lisbon moves to winter time on 25 October 2026; the seed runs in the test's zone.
    const { tables } = createBaseline(Date.UTC(2026, 9, 24, 9), "en");
    const tomorrow = tables.calendar_events!.find(
      (row) => row.title === "Pickup test in the bakery",
    )!;
    expect(tomorrow.starts_at).toBe("2026-10-25T07:30:00+00:00");
    const today = tables.calendar_events!.find((row) => row.title === "Morning round with Atlas")!;
    expect(today.starts_at).toBe("2026-10-24T08:30:00+00:00");
  });
});
