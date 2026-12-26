import { describe, expect, it } from "vitest";
import {
  boardId,
  makeBoard,
  makeBoardProject,
  makeProjectTag,
  makeTag,
  makeTask,
  projectId,
  tagId,
  taskId,
} from "@/lib/data/fixtures";
import {
  ALL_STATUSES,
  DEFAULT_FILTERS,
  OPEN_STATUSES,
  activeFilterCount,
  applyFilters,
  boardsByProject,
  clearedFilters,
  isFiltered,
  matchesFilters,
  parseFilters,
  tagsByProject,
  toggledArchive,
  toggledStatus,
  type MasterRow,
} from "./filters";

const row = (overrides: Partial<MasterRow> & { task: MasterRow["task"] }): MasterRow => ({
  projectName: "Example Studio",
  assigneeName: null,
  tags: [],
  ...overrides,
});

const CLIENTE = makeTag({ id: tagId(1), name: "Cliente", slug: "cliente" });
const INTERNO = makeTag({ id: tagId(2), name: "Interno", slug: "interno" });

describe("parseFilters", () => {
  it("defaults to open work and no other filter", () => {
    expect(parseFilters(new URLSearchParams())).toEqual(DEFAULT_FILTERS);
  });

  it("reads every param", () => {
    const filters = parseFilters(
      new URLSearchParams(
        "project_f=p1&assignee=a1&hitl=1&status=todo,done&q=orç&sort=title&by=agents",
      ),
    );

    expect(filters).toEqual({
      projectId: "p1",
      assigneeId: "a1",
      hitlOnly: true,
      statuses: ["todo", "done"],
      query: "orç",
      tagSlug: null,
      boardSlug: null,
      archived: false,
      sortMode: "title",
      creator: "agents",
    });
  });

  it("treats `status=all` as every status and garbage as the default", () => {
    expect(parseFilters(new URLSearchParams("status=all")).statuses).toEqual(ALL_STATUSES);
    expect(parseFilters(new URLSearchParams("status=nonsense")).statuses).toEqual(OPEN_STATUSES);
  });
});

describe("applyFilters", () => {
  it("round-trips through the URL", () => {
    const filters = parseFilters(new URLSearchParams("project_f=p1&hitl=1&status=todo&q=abc"));
    const params = applyFilters(new URLSearchParams(), filters);

    expect(parseFilters(params)).toEqual(filters);
  });

  it("drops defaults so a pristine list has a clean URL", () => {
    expect(applyFilters(new URLSearchParams("hitl=1&q=x"), DEFAULT_FILTERS).toString()).toBe("");
  });

  it("never touches params it does not own", () => {
    const params = applyFilters(new URLSearchParams("view=list&project=p9&task=t9"), {
      ...DEFAULT_FILTERS,
      hitlOnly: true,
    });

    expect(params.get("view")).toBe("list");
    expect(params.get("project")).toBe("p9");
    expect(params.get("task")).toBe("t9");
    expect(params.get("hitl")).toBe("1");
  });

  it("knows when anything is off its default", () => {
    expect(isFiltered(DEFAULT_FILTERS)).toBe(false);
    expect(isFiltered({ ...DEFAULT_FILTERS, query: " " })).toBe(false);
    expect(isFiltered({ ...DEFAULT_FILTERS, statuses: ALL_STATUSES })).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* The archive mode                                                   */
/* -------------------------------------------------------------------------- */

describe("the archive mode", () => {
  it("reads `archived=1` and writes it back", () => {
    const filters = parseFilters(new URLSearchParams("archived=1"));

    expect(filters.archived).toBe(true);
    expect(applyFilters(new URLSearchParams(), filters).toString()).toBe("archived=1");
  });

  it("defaults to every status in the archive, open work outside it", () => {
    expect(parseFilters(new URLSearchParams("archived=1")).statuses).toEqual(ALL_STATUSES);
    expect(parseFilters(new URLSearchParams()).statuses).toEqual(OPEN_STATUSES);
  });

  it("keeps `?archived=1` clean — the archive's own default status set is not written", () => {
    const params = applyFilters(new URLSearchParams(), {
      ...DEFAULT_FILTERS,
      archived: true,
      statuses: ALL_STATUSES,
    });

    expect(params.get("status")).toBeNull();
    expect(parseFilters(params)).toEqual({
      ...DEFAULT_FILTERS,
      archived: true,
      statuses: ALL_STATUSES,
    });
  });

  it("is a mode, not a filter: it does not light up 'limpar filtros'", () => {
    expect(isFiltered({ ...DEFAULT_FILTERS, archived: true, statuses: ALL_STATUSES })).toBe(false);
    expect(isFiltered({ ...DEFAULT_FILTERS, archived: true, statuses: OPEN_STATUSES })).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* The display order                                                 */
/* -------------------------------------------------------------------------- */

describe("sort mode (?sort=<mode>)", () => {
  it("defaults to urgency and treats garbage as the default", () => {
    expect(parseFilters(new URLSearchParams()).sortMode).toBe("urgency");
    expect(parseFilters(new URLSearchParams("sort=nonsense")).sortMode).toBe("urgency");
    expect(parseFilters(new URLSearchParams("sort=deadline")).sortMode).toBe("deadline");
  });

  it("round-trips through applyFilters and drops the param at its default", () => {
    const withSort = applyFilters(new URLSearchParams(), { ...DEFAULT_FILTERS, sortMode: "title" });
    expect(withSort.get("sort")).toBe("title");

    const cleared = applyFilters(withSort, DEFAULT_FILTERS);
    expect(cleared.has("sort")).toBe(false);
  });

  it("is a viewing preference, not a filter: 'limpar filtros' ignores it", () => {
    expect(isFiltered({ ...DEFAULT_FILTERS, sortMode: "created" })).toBe(false);
  });
});

describe("matchesFilters", () => {
  const task = makeTask({ id: taskId(1), title: "Aprovar orçamento", status: "todo" });

  it("matches the inbox sentinel against a null project", () => {
    const unfiled = row({ task, projectName: "Sem projeto" });
    expect(matchesFilters(unfiled, { ...DEFAULT_FILTERS, projectId: "inbox" })).toBe(true);
    expect(matchesFilters(unfiled, { ...DEFAULT_FILTERS, projectId: "p1" })).toBe(false);
  });

  it("matches the unassigned sentinel against a null assignee", () => {
    expect(matchesFilters(row({ task }), { ...DEFAULT_FILTERS, assigneeId: "none" })).toBe(true);
    expect(matchesFilters(row({ task }), { ...DEFAULT_FILTERS, assigneeId: "a1" })).toBe(false);
  });

  it("searches title, project and assignee, case-insensitively", () => {
    const candidate = row({ task, assigneeName: "Alex" });
    expect(matchesFilters(candidate, { ...DEFAULT_FILTERS, query: "ORÇAMENTO" })).toBe(true);
    expect(matchesFilters(candidate, { ...DEFAULT_FILTERS, query: "STUDIO" })).toBe(true);
    expect(matchesFilters(candidate, { ...DEFAULT_FILTERS, query: "alex" })).toBe(true);
    expect(matchesFilters(candidate, { ...DEFAULT_FILTERS, query: "nada" })).toBe(false);
  });

  it("excludes closed work by default", () => {
    const done = row({ task: makeTask({ id: taskId(2), status: "done" }) });
    expect(matchesFilters(done, DEFAULT_FILTERS)).toBe(false);
    expect(matchesFilters(done, { ...DEFAULT_FILTERS, statuses: ALL_STATUSES })).toBe(true);
  });

  it("keeps only HITL rows when asked", () => {
    const blocker = row({ task: makeTask({ id: taskId(3), is_ai_blocker: true }) });
    expect(matchesFilters(blocker, { ...DEFAULT_FILTERS, hitlOnly: true })).toBe(true);
    expect(matchesFilters(row({ task }), { ...DEFAULT_FILTERS, hitlOnly: true })).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* The tag filter                                                     */
/* -------------------------------------------------------------------------- */

describe("tag filter (?tag=<slug>)", () => {
  it("reads the slug the canvas writes", () => {
    expect(parseFilters(new URLSearchParams("tag=cliente")).tagSlug).toBe("cliente");
    expect(parseFilters(new URLSearchParams()).tagSlug).toBeNull();
  });

  it("round-trips through applyFilters and drops the param at its default", () => {
    const withTag = applyFilters(new URLSearchParams(), { ...DEFAULT_FILTERS, tagSlug: "cliente" });
    expect(withTag.get("tag")).toBe("cliente");

    const cleared = applyFilters(withTag, DEFAULT_FILTERS);
    expect(cleared.has("tag")).toBe(false);
  });

  it("never touches params it does not own", () => {
    const next = applyFilters(new URLSearchParams("view=list&project=p9"), {
      ...DEFAULT_FILTERS,
      tagSlug: "interno",
    });

    expect(next.get("view")).toBe("list");
    expect(next.get("project")).toBe("p9");
    expect(next.get("tag")).toBe("interno");
  });

  it("counts as a filter for the limpar button", () => {
    expect(isFiltered({ ...DEFAULT_FILTERS, tagSlug: "cliente" })).toBe(true);
    expect(isFiltered(DEFAULT_FILTERS)).toBe(false);
  });

  it("keeps only rows whose project wears the tag", () => {
    const filters = { ...DEFAULT_FILTERS, tagSlug: "cliente" };
    const tagged = row({ task: makeTask({ id: taskId(1) }), tags: [CLIENTE, INTERNO] });
    const other = row({ task: makeTask({ id: taskId(2) }), tags: [INTERNO] });
    const untagged = row({ task: makeTask({ id: taskId(3) }) });

    expect(matchesFilters(tagged, filters)).toBe(true);
    expect(matchesFilters(other, filters)).toBe(false);
    expect(matchesFilters(untagged, filters)).toBe(false);
    // Without the filter every row survives.
    expect(matchesFilters(untagged, DEFAULT_FILTERS)).toBe(true);
  });
});

describe("tagsByProject", () => {
  const A = projectId(1);
  const B = projectId(2);

  it("groups tags by project and ignores a link whose tag is gone", () => {
    const map = tagsByProject(
      [CLIENTE, INTERNO],
      [
        makeProjectTag(A, CLIENTE.id),
        makeProjectTag(A, INTERNO.id),
        makeProjectTag(B, INTERNO.id),
        makeProjectTag(B, tagId(9)),
      ],
    );

    expect(map.get(A)?.map((tag) => tag.slug)).toEqual(["cliente", "interno"]);
    expect(map.get(B)?.map((tag) => tag.slug)).toEqual(["interno"]);
  });

  it("returns nothing for a project with no tags", () => {
    expect(tagsByProject([CLIENTE], []).get(A)).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- */
/* ?board=<slug>                                                      */
/* -------------------------------------------------------------------------- */

const STUDIO = makeBoard({ id: boardId(1), title: "Studio", slug: "studio" });
const TWENTY_SIX = makeBoard({ id: boardId(2), title: "2026", slug: "2026" });

describe("board filter", () => {
  it("reads ?board=<slug> off the URL", () => {
    expect(parseFilters(new URLSearchParams("board=studio")).boardSlug).toBe("studio");
  });

  it("drops ?tag when ?board is also present — the two are mutually exclusive", () => {
    const filters = parseFilters(new URLSearchParams("tag=cliente&board=studio"));
    expect(filters.boardSlug).toBe("studio");
    expect(filters.tagSlug).toBeNull();
  });

  it("writes ?board and clears ?tag when a board is chosen", () => {
    const next = applyFilters(new URLSearchParams("tag=cliente"), {
      ...DEFAULT_FILTERS,
      tagSlug: "cliente",
      boardSlug: "studio",
    });

    expect(next.get("board")).toBe("studio");
    expect(next.get("tag")).toBeNull();
  });

  it("drops ?board from the URL once the filter is cleared", () => {
    const next = applyFilters(new URLSearchParams("board=studio"), DEFAULT_FILTERS);
    expect(next.get("board")).toBeNull();
  });

  it("counts as a filter, so 'limpar filtros' appears", () => {
    expect(isFiltered({ ...DEFAULT_FILTERS, boardSlug: "studio" })).toBe(true);
  });

  it("keeps only the rows whose project belongs to that board", () => {
    const inBoard = row({
      task: makeTask({ id: taskId(1), project_id: projectId(1) }),
      boards: [STUDIO],
    });
    const elsewhere = row({
      task: makeTask({ id: taskId(2), project_id: projectId(2) }),
      boards: [TWENTY_SIX],
    });
    const unfiled = row({ task: makeTask({ id: taskId(3) }) });

    const filters = { ...DEFAULT_FILTERS, boardSlug: "studio" };
    expect(matchesFilters(inBoard, filters)).toBe(true);
    expect(matchesFilters(elsewhere, filters)).toBe(false);
    // An unfiled inbox task has no project, so it belongs to no board.
    expect(matchesFilters(unfiled, filters)).toBe(false);
  });
});

describe("boardsByProject", () => {
  it("groups memberships by project and ignores a link to an unknown board", () => {
    const map = boardsByProject(
      [STUDIO, TWENTY_SIX],
      [
        makeBoardProject(STUDIO.id, projectId(1)),
        makeBoardProject(TWENTY_SIX.id, projectId(1)),
        makeBoardProject(boardId(9), projectId(2)),
      ],
    );

    expect(map.get(projectId(1))?.map((board) => board.slug)).toEqual(["studio", "2026"]);
    expect(map.get(projectId(2))).toBeUndefined();
  });
});

describe("creator filter (?by=mine|agents)", () => {
  const mine = row({ task: makeTask({ id: taskId(41), origin: "ui", source: null }) });
  const agent = row({
    task: makeTask({ id: taskId(42), origin: "mcp", source: "agent:builder-1" }),
  });
  const atlas = row({ task: makeTask({ id: taskId(43), origin: "webhook", source: "atlas" }) });
  const n8n = row({ task: makeTask({ id: taskId(44), origin: "webhook", source: "n8n" }) });
  const guest = row({ task: makeTask({ id: taskId(45), origin: "share", source: null }) });
  const all = [mine, agent, atlas, n8n, guest];
  const visible = (by: string): string[] =>
    all
      .filter((r) => matchesFilters(r, parseFilters(new URLSearchParams(by))))
      .map((r) => r.task.id);

  it("defaults to everyone", () => {
    expect(DEFAULT_FILTERS.creator).toBe("all");
    expect(visible("")).toHaveLength(5);
  });

  it("only mine = what Alex created in the app", () => {
    expect(visible("by=mine")).toEqual([taskId(41)]);
  });

  it("only agents = agents and Atlas, not integrations or guests", () => {
    expect(visible("by=agents")).toEqual([taskId(42), taskId(43)]);
  });

  it("round-trips, counts as a filter, and an unknown value means everyone", () => {
    const filters = parseFilters(new URLSearchParams("by=mine"));
    expect(applyFilters(new URLSearchParams(), filters).get("by")).toBe("mine");
    expect(isFiltered(filters)).toBe(true);
    expect(applyFilters(new URLSearchParams("by=mine"), DEFAULT_FILTERS).has("by")).toBe(false);
    expect(parseFilters(new URLSearchParams("by=everyone")).creator).toBe("all");
  });

  it("never changes the order (the sort is untouched)", () => {
    expect(parseFilters(new URLSearchParams("by=agents")).sortMode).toBe("urgency");
  });
});

describe("the filter sheet's helpers", () => {
  it("counts the settings behind the button, not the search or the order", () => {
    expect(activeFilterCount(DEFAULT_FILTERS)).toBe(0);
    expect(activeFilterCount({ ...DEFAULT_FILTERS, query: "x", sortMode: "title" })).toBe(0);
    expect(
      activeFilterCount({
        ...DEFAULT_FILTERS,
        projectId: projectId(1),
        hitlOnly: true,
        creator: "agents",
        statuses: ["todo"],
      }),
    ).toBe(4);
  });

  it("counts the archive mode, which the button hides", () => {
    const archive = parseFilters(new URLSearchParams("archived=1"));
    expect(isFiltered(archive)).toBe(false);
    expect(activeFilterCount(archive)).toBe(1);
  });

  it("clears every narrowing filter and keeps the archive mode and the order", () => {
    const filters = parseFilters(
      new URLSearchParams("archived=1&hitl=1&by=mine&q=x&tag=t&status=done&sort=title"),
    );
    const cleared = { ...filters, ...clearedFilters(filters) };
    expect(isFiltered(cleared)).toBe(false);
    expect(cleared.archived).toBe(true);
    expect(cleared.sortMode).toBe("title");
    expect(cleared.statuses).toEqual(ALL_STATUSES);
  });

  it("toggles one status and keeps the canonical order", () => {
    const on = { ...DEFAULT_FILTERS, ...toggledStatus(DEFAULT_FILTERS, "done") };
    expect(on.statuses).toEqual(["inbox", "todo", "in_progress", "blocked", "review", "done"]);
    const off = { ...on, ...toggledStatus(on, "todo") };
    expect(off.statuses).toEqual(["inbox", "in_progress", "blocked", "review", "done"]);
  });

  it("moves an untouched status set with the archive mode, and keeps a touched one", () => {
    expect(toggledArchive(DEFAULT_FILTERS)).toEqual({ archived: true, statuses: ALL_STATUSES });
    const touched = { ...DEFAULT_FILTERS, statuses: ["todo"] as const };
    expect(toggledArchive(touched)).toEqual({ archived: true });
  });
});
