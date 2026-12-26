import { describe, expect, it } from "vitest";

import { makeBoard, makeProject, makeSnapshot, makeTag, makeTask } from "@/lib/data/fixtures";
import { buildPaletteItems, filterPaletteItems, paletteResults, searchAllItem } from "./items";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const BOARD = "22222222-2222-4222-8222-222222222222";
const TAG = "33333333-3333-4333-8333-333333333333";

const snapshot = makeSnapshot({
  projects: [makeProject({ id: PROJECT, slug: "obra", name: "Obra" })],
  tasks: [
    makeTask({ id: "t1", project_id: PROJECT, title: "Publicar o site" }),
    makeTask({
      id: "t2",
      project_id: null,
      title: "Arquivada",
      archived_at: "2026-09-01T00:00:00Z",
    }),
    makeTask({
      id: "t3",
      project_id: null,
      title: "Eliminada",
      deleted_at: "2026-09-01T00:00:00Z",
    }),
  ],
  boards: [makeBoard({ id: BOARD, slug: "studio", title: "Studio" })],
  tags: [makeTag({ id: TAG, slug: "infra", name: "Infra" })],
});

describe("buildPaletteItems", () => {
  it("includes verbs, projects, boards and tags, and skips archived/deleted tasks", () => {
    const items = buildPaletteItems(snapshot);
    const labels = items.map((item) => item.label);

    expect(labels).toContain("Aprovações");
    expect(labels).toContain("Obra");
    expect(labels).toContain("Studio");
    expect(labels).toContain("Infra");
    expect(labels).toContain("Publicar o site");
    expect(labels).not.toContain("Arquivada");
    expect(labels).not.toContain("Eliminada");
  });

  it("links a task to the list search and a project to the slide-over", () => {
    const items = buildPaletteItems(snapshot);
    expect(items.find((item) => item.label === "Publicar o site")?.href).toBe(
      "/?view=list&q=Publicar%20o%20site",
    );
    expect(items.find((item) => item.label === "Obra")?.href).toBe(`/?project=${PROJECT}`);
  });

  // ⌘K reaches every page the top bar does, and works on a page without the graph.
  it("lists every destination of the top bar, and only those without a snapshot", () => {
    const destinations = buildPaletteItems(null);

    expect(destinations.map((item) => [item.label, item.href])).toEqual([
      ["Sala", "/sala"],
      // The three home destinations the bar has and the palette lacked.
      ["Lista", "/?view=list"],
      ["Canvas", "/?view=canvas"],
      ["Aprovações", "/approvals"],
      // The unfiled tasks are "Triagem" on screen.
      ["Triagem", "/?view=list&inbox=1"],
      // The "Mais" order, group by group: Comunicação, Supervisão, Sistema.
      ["Atlas", "/atlas"],
      // The call view, waiting for the tap that starts the call.
      ["Ligar ao Atlas", "/atlas?ligar=1"],
      ["Correio", "/correio"],
      ["Agenda", "/calendario"],
      ["Contactos", "/contactos"],
      ["Atividade", "/activity"],
      ["Analítica", "/analytics"],
      ["Sentinela", "/sentinela"],
      ["Pesquisa", "/search"],
      ["Definições", "/settings"],
      ["Manual", "/manual"],
    ]);
    expect(buildPaletteItems(snapshot).slice(0, destinations.length)).toEqual(destinations);
  });
});

describe("filterPaletteItems", () => {
  it("every destination fits the empty query, and «chamada» finds the call", () => {
    const items = buildPaletteItems(null);
    expect(filterPaletteItems(items, "")).toHaveLength(items.length);
    expect(filterPaletteItems(items, "chamada").map((item) => item.label)).toEqual([
      "Ligar ao Atlas",
    ]);
    expect(filterPaletteItems(items, "ligar")[0]?.href).toBe("/atlas?ligar=1");
  });

  it("finds Triagem by its old name and Aprovações by HITL", () => {
    const items = buildPaletteItems(null);
    expect(filterPaletteItems(items, "inbox").map((item) => item.label)).toEqual(["Triagem"]);
    expect(filterPaletteItems(items, "HITL").map((item) => item.label)).toEqual(["Aprovações"]);
  });

  const items = buildPaletteItems(snapshot);

  it("returns the head of the list for an empty query", () => {
    expect(filterPaletteItems(items, "", 3)).toHaveLength(3);
  });

  it("matches case-insensitively and ranks prefix matches first", () => {
    const result = filterPaletteItems(items, "pu");
    expect(result[0]?.label).toBe("Publicar o site");
  });

  it("returns nothing when there is no match", () => {
    expect(filterPaletteItems(items, "zzzz")).toEqual([]);
  });
});

describe("paletteResults", () => {
  const items = buildPaletteItems(null);

  it("adds nothing to an empty query", () => {
    expect(paletteResults(items, "  ")).toEqual(filterPaletteItems(items, ""));
  });

  it("ends every non-empty query with the full search, encoded", () => {
    const rows = paletteResults(items, " a&b ");
    expect(rows[rows.length - 1]).toEqual({
      id: "search:all",
      label: "Pesquisar «a&b» em tudo",
      hint: "Projetos, tarefas e notas",
      href: "/search?q=a%26b",
    });
  });

  it("is the only row when no name matches", () => {
    expect(paletteResults(items, "zzzz")).toEqual([searchAllItem("zzzz")]);
    // /search needs two characters: one is not offered "em tudo".
    expect(paletteResults(items, " z ")).toEqual([]);
  });

  it("keeps the matches first", () => {
    expect(paletteResults(items, "senti").map((item) => item.id)).toEqual([
      "go:sentinela",
      "search:all",
    ]);
  });
});
