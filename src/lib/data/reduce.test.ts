import { describe, expect, it } from "vitest";
import {
  boardId,
  edgeId,
  makeBoard,
  makeBoardProject,
  makeEdge,
  makeProject,
  makeProjectTag,
  makeRegion,
  makeSnapshot,
  makeTag,
  makeTask,
  projectId,
  regionId,
  tagId,
  taskId,
} from "./fixtures";
import { applyChange, rebaseChanges, toGraphChange } from "./reduce";
import type { GraphChange } from "./reduce";
import type { GraphSnapshot, TaskRow } from "./types";

const A = projectId(1);
const B = projectId(2);
const HIDDEN = projectId(9); // archived / not in the snapshot

const projectA = makeProject({ id: A, slug: "alpha", name: "Alpha" });
const projectB = makeProject({ id: B, slug: "beta", name: "Beta" });

const taskA1 = makeTask({ id: taskId(1), project_id: A, priority: "medium" });
const taskA2 = makeTask({ id: taskId(2), project_id: A, status: "done", priority: "urgent" });
const taskB1 = makeTask({ id: taskId(3), project_id: B, priority: "low" });
const edgeAB = makeEdge({ id: edgeId(1), source_id: A, target_id: B, kind: "depends_on" });

const base = (): GraphSnapshot =>
  makeSnapshot({
    projects: [projectA, projectB],
    edges: [edgeAB],
    tasks: [taskA1, taskA2, taskB1],
  });

const insertTask = (row: TaskRow): GraphChange => ({
  table: "tasks",
  eventType: "INSERT",
  new: row,
});
const updateTask = (row: TaskRow): GraphChange => ({
  table: "tasks",
  eventType: "UPDATE",
  new: row,
});
const deleteTask = (id: string): GraphChange => ({
  table: "tasks",
  eventType: "DELETE",
  old: { id },
});

describe("applyChange · tasks", () => {
  it("INSERT appends the task and recomputes only its project's stats", () => {
    const snapshot = base();
    const row = makeTask({
      id: taskId(4),
      project_id: A,
      priority: "urgent",
      is_ai_blocker: true,
      deadline_at: "2026-09-18T00:00:00.000Z",
    });

    const next = applyChange(snapshot, insertTask(row));

    expect(next.tasks).toHaveLength(4);
    expect(next.stats[A]).toEqual({
      project_id: A,
      pending_count: 2,
      hitl_count: 1,
      ai_working_count: 0,
      highest_priority: "urgent",
      nearest_deadline: "2026-09-18T00:00:00.000Z",
      done_count: 1,
      archived_count: 0,
    });
    expect(next.stats[B]).toBe(snapshot.stats[B]); // untouched project keeps its row identity
    expect(snapshot.tasks).toHaveLength(3); // pure
  });

  it("INSERT keeps an unfiled inbox task without touching any stats", () => {
    const snapshot = base();
    const row = makeTask({ id: taskId(5), project_id: null, status: "inbox", priority: "urgent" });

    const next = applyChange(snapshot, insertTask(row));

    expect(next.tasks).toContainEqual(row);
    expect(next.stats).toEqual(snapshot.stats);
  });

  it("INSERT for a project outside the snapshot is ignored", () => {
    const snapshot = base();
    const row = makeTask({ id: taskId(6), project_id: HIDDEN });

    expect(applyChange(snapshot, insertTask(row))).toBe(snapshot);
  });

  it("UPDATE replaces the row and rolls the counts forward", () => {
    const snapshot = base();
    const completed: TaskRow = { ...taskA1, status: "done", priority: "medium" };

    const next = applyChange(snapshot, updateTask(completed));

    expect(next.tasks.find((task) => task.id === taskA1.id)?.status).toBe("done");
    expect(next.stats[A]).toMatchObject({
      pending_count: 0,
      done_count: 2,
      highest_priority: null,
      nearest_deadline: null,
    });
  });

  it("UPDATE moving a task between projects recomputes both ends", () => {
    const snapshot = base();
    const moved: TaskRow = { ...taskA1, project_id: B };

    const next = applyChange(snapshot, updateTask(moved));

    expect(next.tasks.find((task) => task.id === taskA1.id)?.project_id).toBe(B);
    expect(next.stats[A]?.pending_count).toBe(0);
    expect(next.stats[B]?.pending_count).toBe(2);
    expect(next.stats[B]?.highest_priority).toBe("medium"); // was 'low'
  });

  it("UPDATE moving a task into a hidden project drops it and recomputes the old project", () => {
    const snapshot = base();
    const moved: TaskRow = { ...taskA1, project_id: HIDDEN };

    const next = applyChange(snapshot, updateTask(moved));

    expect(next.tasks.some((task) => task.id === taskA1.id)).toBe(false);
    expect(next.stats[A]?.pending_count).toBe(0);
    expect(next.stats[A]?.done_count).toBe(1);
  });

  it("UPDATE setting archived_at removes the task and recomputes its project", () => {
    const snapshot = base();
    const archived: TaskRow = { ...taskA1, archived_at: "2026-09-18T00:00:00.000Z" };

    const next = applyChange(snapshot, updateTask(archived));

    expect(next.tasks.some((task) => task.id === taskA1.id)).toBe(false);
    expect(next.stats[A]?.pending_count).toBe(0);
    expect(next.stats[A]?.done_count).toBe(1);
  });

  it("UPDATE setting deleted_at also removes the task", () => {
    const snapshot = base();
    const deleted: TaskRow = { ...taskA1, deleted_at: "2026-09-18T00:00:00.000Z" };

    const next = applyChange(snapshot, updateTask(deleted));

    expect(next.tasks.some((task) => task.id === taskA1.id)).toBe(false);
    expect(next.stats[A]?.pending_count).toBe(0);
  });

  it("UPDATE clearing archived_at re-adds the task and recomputes stats", () => {
    const snapshot = base();
    const archived: TaskRow = { ...taskA1, archived_at: "2026-09-18T00:00:00.000Z" };
    const archivedSnapshot = applyChange(snapshot, updateTask(archived));

    const restored = applyChange(archivedSnapshot, updateTask({ ...archived, archived_at: null }));

    expect(restored.tasks.some((task) => task.id === taskA1.id)).toBe(true);
    expect(restored.stats[A]?.pending_count).toBe(1);
  });

  it("UPDATE filing an inbox task into a project recomputes that project", () => {
    const inboxTask = makeTask({ id: taskId(7), project_id: null, status: "inbox" });
    const snapshot = makeSnapshot({ projects: [projectA, projectB], tasks: [inboxTask] });

    const next = applyChange(snapshot, updateTask({ ...inboxTask, project_id: B, status: "todo" }));

    expect(next.stats[B]?.pending_count).toBe(1);
    expect(next.stats[A]?.pending_count).toBe(0);
  });

  it("DELETE removes the task and recomputes its project", () => {
    const snapshot = base();

    const next = applyChange(snapshot, deleteTask(taskA1.id));

    expect(next.tasks).toHaveLength(2);
    expect(next.stats[A]?.pending_count).toBe(0);
  });

  it("DELETE of an unknown task returns the same snapshot", () => {
    const snapshot = base();
    expect(applyChange(snapshot, deleteTask(taskId(99)))).toBe(snapshot);
  });
});

describe("applyChange · projects", () => {
  it("INSERT adds the node with an all-zero stats row", () => {
    const snapshot = base();
    const row = makeProject({ id: projectId(3), slug: "gamma" });

    const next = applyChange(snapshot, { table: "projects", eventType: "INSERT", new: row });

    expect(next.projects).toHaveLength(3);
    expect(next.stats[row.id]).toEqual({
      project_id: row.id,
      pending_count: 0,
      hitl_count: 0,
      ai_working_count: 0,
      highest_priority: null,
      nearest_deadline: null,
      done_count: 0,
      archived_count: 0,
    });
  });

  it("INSERT of an already-archived project is ignored", () => {
    const snapshot = base();
    const row = makeProject({
      id: projectId(4),
      status: "archived",
      archived_at: "2026-09-16T00:00:00.000Z",
    });

    expect(applyChange(snapshot, { table: "projects", eventType: "INSERT", new: row })).toBe(
      snapshot,
    );
  });

  it("UPDATE replaces the row and leaves stats alone (no task changed)", () => {
    const snapshot = base();
    const renamed = { ...projectA, name: "Alpha renamed", position_x: 240 };

    const next = applyChange(snapshot, { table: "projects", eventType: "UPDATE", new: renamed });

    expect(next.projects[0]?.name).toBe("Alpha renamed");
    expect(next.projects[0]?.position_x).toBe(240);
    expect(next.stats).toBe(snapshot.stats);
    expect(next.tasks).toBe(snapshot.tasks);
  });

  it("UPDATE to archived removes the project, its edges, its tasks and its stats", () => {
    const snapshot = base();
    const archived = { ...projectA, status: "archived", archived_at: "2026-09-16T10:00:00.000Z" };

    const next = applyChange(snapshot, { table: "projects", eventType: "UPDATE", new: archived });

    expect(next.projects.map((project) => project.id)).toEqual([B]);
    expect(next.edges).toHaveLength(0); // edgeAB pointed at A
    expect(next.tasks.map((task) => task.id)).toEqual([taskB1.id]);
    expect(next.stats[A]).toBeUndefined();
    expect(next.stats[B]).toBeDefined();
  });

  it("UPDATE with only archived_at set (status not yet written) also archives", () => {
    const snapshot = base();
    const archived = { ...projectB, archived_at: "2026-09-16T10:00:00.000Z" };

    const next = applyChange(snapshot, { table: "projects", eventType: "UPDATE", new: archived });

    expect(next.projects.map((project) => project.id)).toEqual([A]);
  });

  it("DELETE removes the project and everything hanging off it", () => {
    const snapshot = base();

    const next = applyChange(snapshot, {
      table: "projects",
      eventType: "DELETE",
      old: { id: B },
    });

    expect(next.projects.map((project) => project.id)).toEqual([A]);
    expect(next.edges).toHaveLength(0);
    expect(next.tasks.map((task) => task.id)).toEqual([taskA1.id, taskA2.id]);
    expect(next.stats[B]).toBeUndefined();
  });

  it("DELETE of an unknown project returns the same snapshot", () => {
    const snapshot = base();
    expect(
      applyChange(snapshot, { table: "projects", eventType: "DELETE", old: { id: HIDDEN } }),
    ).toBe(snapshot);
  });
});

describe("applyChange · project_edges", () => {
  it("INSERT adds an edge between two visible projects", () => {
    const snapshot = base();
    const row = makeEdge({ id: edgeId(2), source_id: B, target_id: A, kind: "blocks" });

    const next = applyChange(snapshot, { table: "project_edges", eventType: "INSERT", new: row });

    expect(next.edges).toHaveLength(2);
    expect(next.stats).toBe(snapshot.stats);
  });

  it("INSERT is ignored when an endpoint is not in the snapshot", () => {
    const snapshot = base();
    const row = makeEdge({ id: edgeId(3), source_id: A, target_id: HIDDEN });

    expect(applyChange(snapshot, { table: "project_edges", eventType: "INSERT", new: row })).toBe(
      snapshot,
    );
  });

  it("UPDATE replaces the edge by id", () => {
    const snapshot = base();
    const relabelled = { ...edgeAB, kind: "blocks" as const, label: "hard block" };

    const next = applyChange(snapshot, {
      table: "project_edges",
      eventType: "UPDATE",
      new: relabelled,
    });

    expect(next.edges).toHaveLength(1);
    expect(next.edges[0]?.kind).toBe("blocks");
    expect(next.edges[0]?.label).toBe("hard block");
  });

  it("DELETE removes the edge, and an unknown id changes nothing", () => {
    const snapshot = base();

    const next = applyChange(snapshot, {
      table: "project_edges",
      eventType: "DELETE",
      old: { id: edgeAB.id },
    });
    expect(next.edges).toHaveLength(0);

    expect(
      applyChange(snapshot, {
        table: "project_edges",
        eventType: "DELETE",
        old: { id: edgeId(8) },
      }),
    ).toBe(snapshot);
  });
});

describe("toGraphChange", () => {
  it("decodes an INSERT payload", () => {
    const change = toGraphChange({
      eventType: "INSERT",
      schema: "public",
      table: "tasks",
      new: { ...taskA1, id: taskId(11) },
      old: {},
    });

    expect(change?.table).toBe("tasks");
    expect(change?.eventType).toBe("INSERT");
  });

  it("decodes a DELETE payload that only carries the primary key", () => {
    const change = toGraphChange({
      eventType: "DELETE",
      schema: "public",
      table: "projects",
      old: { id: A },
    });

    expect(change).toEqual({ table: "projects", eventType: "DELETE", old: { id: A } });
  });

  it("rejects other tables, other schemas, and rows without an id", () => {
    expect(toGraphChange({ eventType: "INSERT", table: "approvals", new: { id: A } })).toBeNull();
    expect(
      toGraphChange({ eventType: "INSERT", schema: "auth", table: "tasks", new: { id: A } }),
    ).toBeNull();
    expect(toGraphChange({ eventType: "INSERT", table: "tasks", new: {} })).toBeNull();
    expect(toGraphChange({ eventType: "DELETE", table: "tasks", old: {} })).toBeNull();
    expect(toGraphChange({ eventType: "TRUNCATE", table: "tasks", new: { id: A } })).toBeNull();
  });

  it("round-trips through applyChange", () => {
    const snapshot = base();
    const row = makeTask({ id: taskId(12), project_id: A, priority: "urgent" });
    const change = toGraphChange({
      eventType: "INSERT",
      schema: "public",
      table: "tasks",
      new: { ...row },
    });

    if (change === null) throw new Error("expected the payload to decode");
    const next = applyChange(snapshot, change);
    expect(next.stats[A]?.pending_count).toBe(2);
    expect(next.stats[A]?.highest_priority).toBe("urgent");
  });
});

/* -------------------------------------------------------------------------- */
/* Tags and project_tags                                                      */
/* -------------------------------------------------------------------------- */

const TAG_A = tagId(1);
const TAG_B = tagId(2);

const tagA = makeTag({ id: TAG_A, name: "Cliente", slug: "cliente" });
const tagB = makeTag({ id: TAG_B, name: "Interno", slug: "interno", colour: "orange" });

const tagged = (): GraphSnapshot =>
  makeSnapshot({
    projects: [projectA, projectB],
    tasks: [taskA1],
    tags: [tagA, tagB],
    projectTags: [makeProjectTag(A, TAG_A), makeProjectTag(B, TAG_B)],
  });

describe("applyChange — tags", () => {
  it("appends an inserted tag and replaces an updated one", () => {
    const inserted = applyChange(tagged(), {
      table: "tags",
      eventType: "INSERT",
      new: makeTag({ id: tagId(3), name: "Urgente", slug: "urgente", colour: "terracotta" }),
    });
    expect(inserted.tags).toHaveLength(3);

    const renamed = applyChange(inserted, {
      table: "tags",
      eventType: "UPDATE",
      new: { ...tagA, name: "Clientes", colour: "muted" },
    });
    expect(renamed.tags).toHaveLength(3);
    expect(renamed.tags.find((tag) => tag.id === TAG_A)?.name).toBe("Clientes");
    expect(renamed.tags.find((tag) => tag.id === TAG_A)?.colour).toBe("muted");
  });

  it("takes the links with it on DELETE (the Postgres cascade emits no child events)", () => {
    const next = applyChange(tagged(), {
      table: "tags",
      eventType: "DELETE",
      old: { id: TAG_A },
    });

    expect(next.tags.map((tag) => tag.id)).toEqual([TAG_B]);
    expect(next.projectTags.map((link) => link.tag_id)).toEqual([TAG_B]);
  });

  it("returns the same snapshot for a tag it does not have", () => {
    const base = tagged();
    expect(applyChange(base, { table: "tags", eventType: "DELETE", old: { id: tagId(9) } })).toBe(
      base,
    );
  });
});

describe("applyChange — project_tags (composite key)", () => {
  it("adds a link and is idempotent on a repeat INSERT", () => {
    const first = applyChange(tagged(), {
      table: "project_tags",
      eventType: "INSERT",
      new: makeProjectTag(B, TAG_A),
    });
    expect(first.projectTags).toHaveLength(3);

    const again = applyChange(first, {
      table: "project_tags",
      eventType: "INSERT",
      new: makeProjectTag(B, TAG_A),
    });
    expect(again.projectTags).toHaveLength(3);
  });

  it("deletes on the pair, not on an id", () => {
    const next = applyChange(tagged(), {
      table: "project_tags",
      eventType: "DELETE",
      old: { project_id: A, tag_id: TAG_A },
    });

    expect(next.projectTags.map((link) => link.project_id)).toEqual([B]);
  });

  it("ignores a link to a project the snapshot does not render", () => {
    const base = tagged();
    expect(
      applyChange(base, {
        table: "project_tags",
        eventType: "INSERT",
        new: makeProjectTag(HIDDEN, TAG_A),
      }),
    ).toBe(base);
  });

  it("drops the links of a project that gets archived", () => {
    const next = applyChange(tagged(), {
      table: "projects",
      eventType: "UPDATE",
      new: { ...projectA, status: "archived" },
    });

    expect(next.projects.map((project) => project.id)).toEqual([B]);
    expect(next.projectTags.map((link) => link.project_id)).toEqual([B]);
    // The tag itself is a node of its own and stays.
    expect(next.tags).toHaveLength(2);
  });
});

describe("toGraphChange — tag payloads", () => {
  it("decodes both tables", () => {
    expect(
      toGraphChange({ eventType: "INSERT", schema: "public", table: "tags", new: { ...tagA } }),
    ).toMatchObject({ table: "tags", eventType: "INSERT" });

    expect(
      toGraphChange({
        eventType: "DELETE",
        schema: "public",
        table: "project_tags",
        old: { project_id: A, tag_id: TAG_A },
      }),
    ).toMatchObject({ table: "project_tags", eventType: "DELETE" });
  });

  it("refuses a project_tags payload missing half of the composite key", () => {
    expect(
      toGraphChange({
        eventType: "DELETE",
        schema: "public",
        table: "project_tags",
        old: { project_id: A },
      }),
    ).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Signed cover URLs (`20260916000020_covers_private.sql`)                    */
/* -------------------------------------------------------------------------- */

describe("applyChange — coverUrls", () => {
  const URL_A = "https://storage.test/sign/a.webp?token=t";
  const URL_B = "https://storage.test/sign/b.webp?token=t";

  const withCovers = (): GraphSnapshot =>
    makeSnapshot({
      projects: [
        makeProject({ id: A, cover_thumb_path: "projects/a/cover.thumb.webp" }),
        makeProject({ id: B, cover_thumb_path: "projects/b/cover.thumb.webp" }),
      ],
      tasks: [taskA1],
      coverUrls: { [A]: URL_A, [B]: URL_B },
    });

  it("carries the map through an unrelated change untouched", () => {
    const next = applyChange(withCovers(), updateTask(taskA1));
    expect(next.coverUrls).toEqual({ [A]: URL_A, [B]: URL_B });
  });

  it("leaves a newly set cover absent — only the server can sign it, after a refresh", () => {
    const snapshot = makeSnapshot({ projects: [makeProject({ id: A })], tasks: [] });
    expect(snapshot.coverUrls).toEqual({});

    const next = applyChange(snapshot, {
      table: "projects",
      eventType: "UPDATE",
      new: makeProject({ id: A, cover_thumb_path: "projects/a/cover.thumb.webp" }),
    });

    expect(next.coverUrls).toEqual({});
    expect(next.projects[0]?.cover_thumb_path).toBe("projects/a/cover.thumb.webp");
  });

  it("keeps the old URL when the path changes — the signature is stale, not wrong", () => {
    const next = applyChange(withCovers(), {
      table: "projects",
      eventType: "UPDATE",
      new: makeProject({ id: A, cover_thumb_path: "projects/a/cover.thumb.jpg" }),
    });

    expect(next.coverUrls).toEqual({ [A]: URL_A, [B]: URL_B });
  });

  it("drops the entry when the cover is removed, so a deleted cover stops painting", () => {
    const next = applyChange(withCovers(), {
      table: "projects",
      eventType: "UPDATE",
      new: makeProject({ id: A, cover_thumb_path: null }),
    });

    expect(next.coverUrls).toEqual({ [B]: URL_B });
  });

  it("drops the entry when the project is archived or deleted", () => {
    const archived = applyChange(withCovers(), {
      table: "projects",
      eventType: "UPDATE",
      new: makeProject({ id: A, status: "archived" }),
    });
    expect(archived.coverUrls).toEqual({ [B]: URL_B });

    const deleted = applyChange(withCovers(), {
      table: "projects",
      eventType: "DELETE",
      old: { id: B },
    });
    expect(deleted.coverUrls).toEqual({ [A]: URL_A });
  });
});

/* -------------------------------------------------------------------------- */
/* Boards and board_projects                                                  */
/* -------------------------------------------------------------------------- */

const BOARD = boardId(1);
const OTHER_BOARD = boardId(2);

const studio = makeBoard({ id: BOARD, title: "Studio", slug: "studio" });

const withBoards = (): GraphSnapshot =>
  makeSnapshot({
    projects: [projectA, projectB],
    boards: [studio],
    boardProjects: [makeBoardProject(BOARD, A)],
  });

describe("applyChange — boards", () => {
  it("appends a board that groups nothing; a title card is a node in its own right", () => {
    const next = applyChange(withBoards(), {
      table: "boards",
      eventType: "INSERT",
      new: makeBoard({ id: OTHER_BOARD, title: "2026", slug: "2026" }),
    });

    expect(next.boards).toHaveLength(2);
    expect(next.boards.map((board) => board.slug)).toContain("2026");
  });

  it("replaces a renamed / recoloured / moved board in place", () => {
    const next = applyChange(withBoards(), {
      table: "boards",
      eventType: "UPDATE",
      new: makeBoard({
        id: BOARD,
        title: "Studio PT",
        slug: "studio",
        colour: "orange",
        position: { x: 12, y: -40 },
      }),
    });

    expect(next.boards).toHaveLength(1);
    expect(next.boards[0]?.title).toBe("Studio PT");
    expect(next.boards[0]?.colour).toBe("orange");
    expect(next.boards[0]?.position).toEqual({ x: 12, y: -40 });
  });

  it("drops the memberships with the board — the cascade emits no child events", () => {
    const next = applyChange(withBoards(), {
      table: "boards",
      eventType: "DELETE",
      old: { id: BOARD },
    });

    expect(next.boards).toEqual([]);
    expect(next.boardProjects).toEqual([]);
  });

  it("returns the same snapshot when an unknown board is deleted", () => {
    const snapshot = withBoards();
    expect(
      applyChange(snapshot, { table: "boards", eventType: "DELETE", old: { id: OTHER_BOARD } }),
    ).toBe(snapshot);
  });

  it("drops a board image URL when the image is removed, and keeps it otherwise", () => {
    const snapshot = makeSnapshot({
      projects: [projectA],
      boards: [makeBoard({ id: BOARD, image_thumb_path: "boards/b/image.thumb.webp" })],
      boardImageUrls: { [BOARD]: "https://storage.test/board?token=t" },
    });

    const kept = applyChange(snapshot, {
      table: "boards",
      eventType: "UPDATE",
      new: makeBoard({
        id: BOARD,
        title: "Renamed",
        image_thumb_path: "boards/b/image.thumb.webp",
      }),
    });
    expect(kept.boardImageUrls).toEqual({ [BOARD]: "https://storage.test/board?token=t" });

    const removed = applyChange(snapshot, {
      table: "boards",
      eventType: "UPDATE",
      new: makeBoard({ id: BOARD, image_thumb_path: null }),
    });
    expect(removed.boardImageUrls).toEqual({});

    const deleted = applyChange(snapshot, {
      table: "boards",
      eventType: "DELETE",
      old: { id: BOARD },
    });
    expect(deleted.boardImageUrls).toEqual({});
  });
});

describe("applyChange — board_projects", () => {
  it("adds a membership row keyed on the composite pair", () => {
    const next = applyChange(withBoards(), {
      table: "board_projects",
      eventType: "INSERT",
      new: makeBoardProject(BOARD, B),
    });

    expect(next.boardProjects).toHaveLength(2);
  });

  it("ignores a membership whose project the snapshot does not render", () => {
    const snapshot = withBoards();
    expect(
      applyChange(snapshot, {
        table: "board_projects",
        eventType: "INSERT",
        new: makeBoardProject(BOARD, HIDDEN),
      }),
    ).toBe(snapshot);
  });

  it("removes a membership on DELETE, matching both halves of the key", () => {
    const next = applyChange(withBoards(), {
      table: "board_projects",
      eventType: "DELETE",
      old: { board_id: BOARD, project_id: A },
    });

    expect(next.boardProjects).toEqual([]);
  });

  it("keeps the board when its last project is archived; only the membership goes", () => {
    const next = applyChange(withBoards(), {
      table: "projects",
      eventType: "UPDATE",
      new: makeProject({ id: A, slug: "alpha", status: "archived" }),
    });

    expect(next.boards).toHaveLength(1);
    expect(next.boardProjects).toEqual([]);
  });
});

describe("toGraphChange — board tables", () => {
  it("accepts a boards delete carrying only the id", () => {
    expect(toGraphChange({ table: "boards", eventType: "DELETE", old: { id: BOARD } })).toEqual({
      table: "boards",
      eventType: "DELETE",
      old: { id: BOARD },
    });
  });

  it("requires both halves of the board_projects composite key", () => {
    expect(
      toGraphChange({ table: "board_projects", eventType: "DELETE", old: { board_id: BOARD } }),
    ).toBeNull();

    expect(
      toGraphChange({
        table: "board_projects",
        eventType: "DELETE",
        old: { board_id: BOARD, project_id: A },
      }),
    ).not.toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* An edited line has to reach the other tab                                  */
/* -------------------------------------------------------------------------- */

describe("applyChange — edge edits", () => {
  it("UPDATE carries a project edge's new style and text", () => {
    const restyled = {
      ...edgeAB,
      label: "fornece",
      style: { colour: "orange", width: 3, show_label: true },
    };

    const next = applyChange(base(), {
      table: "project_edges",
      eventType: "UPDATE",
      new: restyled,
    });

    expect(next.edges).toHaveLength(1);
    expect(next.edges[0]?.label).toBe("fornece");
    expect(next.edges[0]?.style).toEqual({ colour: "orange", width: 3, show_label: true });
  });

  it("UPDATE on board_projects replaces the row in place, keyed on the pair", () => {
    const next = applyChange(withBoards(), {
      table: "board_projects",
      eventType: "UPDATE",
      new: makeBoardProject(BOARD, A, { label: "agrupa", style: { dash: "dotted" } }),
    });

    // Edited, not duplicated: the composite key is the identity.
    expect(next.boardProjects).toHaveLength(1);
    expect(next.boardProjects[0]?.label).toBe("agrupa");
    expect(next.boardProjects[0]?.style).toEqual({ dash: "dotted" });
  });

  it("decodes both UPDATE payloads off the wire", () => {
    expect(
      toGraphChange({
        schema: "public",
        table: "project_edges",
        eventType: "UPDATE",
        new: { id: edgeAB.id, style: { width: 2 } },
      }),
    ).toMatchObject({ table: "project_edges", eventType: "UPDATE" });

    expect(
      toGraphChange({
        schema: "public",
        table: "board_projects",
        eventType: "UPDATE",
        new: { board_id: BOARD, project_id: A, label: "agrupa" },
      }),
    ).toMatchObject({ table: "board_projects", eventType: "UPDATE" });
  });
});

/* -------------------------------------------------------------------------- */
/* Regions                                                                    */
/* -------------------------------------------------------------------------- */

const REGION = regionId(1);
const OTHER_REGION = regionId(2);

const studioRegion = makeRegion({ id: REGION, title: "Studio", x: 100, y: 200 });

const withRegions = (): GraphSnapshot =>
  makeSnapshot({ projects: [projectA, projectB], regions: [studioRegion] });

describe("applyChange — regions", () => {
  it("INSERT adds the region and keeps the list in paint order", () => {
    const next = applyChange(withRegions(), {
      table: "regions",
      eventType: "INSERT",
      new: makeRegion({ id: OTHER_REGION, title: "Interno", z_index: -2 }),
    });

    // Sorted by z_index, so the one sent *behind* lands first however it arrived.
    expect(next.regions.map((region) => region.title)).toEqual(["Interno", "Studio"]);
  });

  it("UPDATE replaces the row in place and re-sorts on z_index", () => {
    const start = applyChange(withRegions(), {
      table: "regions",
      eventType: "INSERT",
      new: makeRegion({ id: OTHER_REGION, title: "Interno", z_index: 5 }),
    });
    expect(start.regions.map((region) => region.title)).toEqual(["Studio", "Interno"]);

    const next = applyChange(start, {
      table: "regions",
      eventType: "UPDATE",
      new: makeRegion({ id: OTHER_REGION, title: "Interno", z_index: -5 }),
    });

    expect(next.regions.map((region) => region.title)).toEqual(["Interno", "Studio"]);
  });

  it("UPDATE carries geometry, colour and opacity", () => {
    const next = applyChange(withRegions(), {
      table: "regions",
      eventType: "UPDATE",
      new: {
        ...studioRegion,
        x: 500,
        y: -40,
        width: 900,
        height: 600,
        colour: "orange",
        opacity: 0.35,
      },
    });

    expect(next.regions[0]).toMatchObject({
      x: 500,
      y: -40,
      width: 900,
      height: 600,
      colour: "orange",
      opacity: 0.35,
    });
  });

  it("DELETE removes it, and an unknown id returns the same snapshot", () => {
    const start = withRegions();

    const gone = applyChange(start, {
      table: "regions",
      eventType: "DELETE",
      old: { id: REGION },
    });
    expect(gone.regions).toHaveLength(0);

    expect(
      applyChange(start, { table: "regions", eventType: "DELETE", old: { id: OTHER_REGION } }),
    ).toBe(start);
  });

  it("a region survives losing every project — it references none", () => {
    const start = withRegions();

    const next = applyChange(start, { table: "projects", eventType: "DELETE", old: { id: A } });

    expect(next.projects.map((project) => project.id)).toEqual([B]);
    expect(next.regions).toEqual(start.regions);
  });
});

describe("toGraphChange — region payloads", () => {
  it("accepts a regions delete carrying only the id", () => {
    expect(toGraphChange({ table: "regions", eventType: "DELETE", old: { id: REGION } })).toEqual({
      table: "regions",
      eventType: "DELETE",
      old: { id: REGION },
    });
  });

  it("refuses a regions payload with no id at all", () => {
    expect(
      toGraphChange({ table: "regions", eventType: "INSERT", new: { title: "x" } }),
    ).toBeNull();
  });
});

// The catch-up path: changes delivered while a fresh snapshot was being read.
describe("rebaseChanges", () => {
  const at = (iso: string) => ({ updated_at: iso });

  it("re-applies a change the fresh snapshot does not hold, and recomputes its stats", () => {
    const late = makeTask({ id: taskId(7), project_id: B, priority: "urgent" });
    const next = rebaseChanges(base(), [{ table: "tasks", eventType: "INSERT", new: late }]);
    expect(next.tasks.map((task) => task.id)).toContain(late.id);
    expect(next.stats[B]?.pending_count).toBe(2);
  });

  it("re-applying a version the fresh snapshot already holds leaves its rows as they are", () => {
    const v3 = { ...taskA1, title: "v3", ...at("2026-11-14T10:00:09.000Z") };
    const fresh = makeSnapshot({ projects: [projectA, projectB], tasks: [v3] });
    const next = rebaseChanges(fresh, [
      {
        table: "tasks",
        eventType: "UPDATE",
        new: { ...taskA1, title: "v1", ...at("2026-11-14T10:00:01.000Z") },
      },
      { table: "tasks", eventType: "UPDATE", new: v3 },
    ]);
    expect(next.tasks).toEqual(fresh.tasks);
    expect(next.stats).toEqual(fresh.stats);
  });

  it("applies a newer version than the fresh snapshot's, in delivery order", () => {
    const fresh = makeSnapshot({
      projects: [projectA, projectB],
      tasks: [{ ...taskA1, title: "v1", ...at("2026-11-14T10:00:01.000Z") }],
    });
    const changes: GraphChange[] = [
      {
        table: "tasks",
        eventType: "UPDATE",
        new: { ...taskA1, title: "v2", ...at("2026-11-14T10:00:02+00:00") },
      },
      {
        table: "tasks",
        eventType: "UPDATE",
        new: { ...taskA1, title: "v3", ...at("2026-11-14T10:00:03.5+00:00") },
      },
    ];
    expect(rebaseChanges(fresh, changes).tasks[0]?.title).toBe("v3");
  });

  it("re-applies deletes and link changes idempotently", () => {
    const fresh = makeSnapshot({
      projects: [projectA, projectB],
      tasks: [taskA1, taskB1],
      tags: [makeTag({ id: tagId(1) })],
      projectTags: [makeProjectTag(A, tagId(1))],
    });
    const next = rebaseChanges(fresh, [
      // already gone in the fresh read: nothing to do
      { table: "tasks", eventType: "DELETE", old: { id: taskA2.id } },
      // committed after the read: removed now
      { table: "tasks", eventType: "DELETE", old: { id: taskB1.id } },
      // already linked: stays one link
      { table: "project_tags", eventType: "INSERT", new: makeProjectTag(A, tagId(1)) },
    ]);
    expect(next.tasks.map((task) => task.id)).toEqual([taskA1.id]);
    expect(next.projectTags).toHaveLength(1);
  });

  it("returns the fresh snapshot itself when nothing was delivered", () => {
    const fresh = base();
    expect(rebaseChanges(fresh, [])).toBe(fresh);
  });

  // `moddatetime` stamps the transaction start: of two overlapping writes,
  // the one that started first can commit last and so carry the older stamp. Realtime delivers in
  // commit order; the version the database ends with is the one delivered last,
  // so the stamps are not compared at all (which changes to pass is the hook's call).
  describe("commit order, not stamp order", () => {
    const early = { ...taskA1, title: "agente", ...at("2026-11-14T10:00:00.010Z") };
    const late = { ...taskA1, title: "Alex", ...at("2026-11-14T10:00:00.000Z") };
    const delivered: GraphChange[] = [
      { table: "tasks", eventType: "UPDATE", new: early },
      { table: "tasks", eventType: "UPDATE", new: late },
    ];

    it("ends on the version committed last, whichever of the two the read holds", () => {
      for (const held of [early, late]) {
        const fresh = makeSnapshot({ projects: [projectA, projectB], tasks: [held] });
        expect(rebaseChanges(fresh, delivered).tasks[0]?.title).toBe("Alex");
      }
    });

    // The earlier commit was already let go; the read holds it, the later one is applied.
    it("applies the version committed last over a read holding the newer-stamped one", () => {
      const fresh = makeSnapshot({ projects: [projectA, projectB], tasks: [early] });
      const next = rebaseChanges(fresh, [{ table: "tasks", eventType: "UPDATE", new: late }]);
      expect(next.tasks[0]?.title).toBe("Alex");
    });

    // Two versions in the same millisecond: the one delivered last wins.
    it("tells apart two versions written in the same millisecond by delivery order", () => {
      const v1 = { ...taskA1, title: "v1", updated_at: "2026-11-14T10:00:00.123456+00:00" };
      const v2 = { ...taskA1, title: "v2", updated_at: "2026-11-14T10:00:00.123789+00:00" };
      const fresh = makeSnapshot({ projects: [projectA, projectB], tasks: [v1] });
      const next = rebaseChanges(fresh, [
        { table: "tasks", eventType: "UPDATE", new: v1 },
        { table: "tasks", eventType: "UPDATE", new: v2 },
      ]);
      expect(next.tasks[0]?.title).toBe("v2");
    });

    // getGraph filters tasks by its projects query: a task moved into a project that query
    // could not see yet is missing from the read even though the tasks query ran later.
    it("puts back a task the read filtered out with a project it could not see yet", () => {
      const C = projectId(3);
      const moved = { ...taskA1, project_id: C, ...at("2026-11-14T10:00:01.000Z") };
      const other = { ...taskB1, title: "Outra", ...at("2026-11-14T10:00:02.000Z") };
      const fresh = makeSnapshot({ projects: [projectA, projectB], tasks: [taskA2, other] });
      const next = rebaseChanges(fresh, [
        { table: "projects", eventType: "INSERT", new: makeProject({ id: C, slug: "gamma" }) },
        { table: "tasks", eventType: "UPDATE", new: moved },
        { table: "tasks", eventType: "UPDATE", new: other },
      ]);
      expect(next.tasks.find((task) => task.id === taskA1.id)?.project_id).toBe(C);
    });
  });

  // A link re-applied on a read that no longer has its tag/board, followed by
  // that tag/board's delete: the cascade sends no event for the link, so the delete drops it.
  it("leaves no orphan link when the tag or board was deleted after the link was added", () => {
    const fresh = makeSnapshot({ projects: [projectA, projectB] });
    const tag = tagId(5);
    const board = boardId(5);
    const next = rebaseChanges(fresh, [
      { table: "project_tags", eventType: "INSERT", new: makeProjectTag(B, tag) },
      { table: "board_projects", eventType: "INSERT", new: makeBoardProject(board, B) },
      { table: "tags", eventType: "DELETE", old: { id: tag } },
      { table: "boards", eventType: "DELETE", old: { id: board } },
    ]);
    expect(next.projectTags).toEqual([]);
    expect(next.boardProjects).toEqual([]);
  });

  it("returns the snapshot itself for a tag or board delete that touches nothing", () => {
    const fresh = makeSnapshot({ projects: [projectA, projectB] });
    expect(applyChange(fresh, { table: "tags", eventType: "DELETE", old: { id: tagId(8) } })).toBe(
      fresh,
    );
    expect(
      applyChange(fresh, { table: "boards", eventType: "DELETE", old: { id: boardId(8) } }),
    ).toBe(fresh);
  });
});

/**
 * Postgres leaves an unchanged out-of-line (TOAST) value out of an UPDATE, so a long description
 * arrives as a missing key. It used to become `undefined` and take the page down in the panel.
 */
describe("an update without its large text columns", () => {
  const without = <T extends object>(row: T, ...keys: (keyof T)[]): T => {
    const copy = { ...row };
    for (const key of keys) delete copy[key];
    return copy;
  };

  it("keeps the text the snapshot already has", () => {
    const project = makeProject({
      id: projectId(1),
      context_md: "long context",
      goals_md: "goals",
    });
    const task = makeTask({
      id: taskId(1),
      project_id: project.id,
      description_md: "long description",
      result_md: "long result",
    });
    const snapshot = makeSnapshot({ projects: [project], tasks: [task] });

    const afterTask = applyChange(snapshot, {
      table: "tasks",
      eventType: "UPDATE",
      new: without({ ...task, status: "in_progress" as const }, "description_md", "result_md"),
    });
    expect(afterTask.tasks[0]).toMatchObject({
      status: "in_progress",
      description_md: "long description",
      result_md: "long result",
    });

    const afterProject = applyChange(afterTask, {
      table: "projects",
      eventType: "UPDATE",
      new: without({ ...project, name: "Renamed" }, "context_md", "goals_md"),
    });
    expect(afterProject.projects[0]).toMatchObject({
      name: "Renamed",
      context_md: "long context",
      goals_md: "goals",
    });
  });

  it("still clears a text that was emptied", () => {
    const task = makeTask({ id: taskId(1), description_md: "text", result_md: "result" });
    const next = applyChange(makeSnapshot({ tasks: [task] }), {
      table: "tasks",
      eventType: "UPDATE",
      new: { ...task, description_md: "", result_md: null },
    });
    expect(next.tasks[0]).toMatchObject({ description_md: "", result_md: null });
  });

  it("gives a row it never had empty text rather than undefined", () => {
    const task = makeTask({ id: taskId(9), description_md: "long" });
    const next = applyChange(makeSnapshot({}), {
      table: "tasks",
      eventType: "UPDATE",
      new: without(task, "description_md", "result_md", "metadata"),
    });
    expect(next.tasks[0]).toMatchObject({ description_md: "", result_md: null, metadata: {} });
  });
});
