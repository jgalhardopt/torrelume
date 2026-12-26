import { describe, expect, it } from "vitest";
import {
  boardId,
  makeBoard,
  makeBoardProject,
  makeProjectTag,
  makeRegion,
  makeTag,
  regionId,
} from "@/lib/data/fixtures";
import type { ProjectEdgeRow, ProjectRow, ProjectStats } from "@/lib/data/types";
import {
  BOARD_CENTROID_OFFSET_Y,
  EDITABLE_EDGE_TYPE,
  BOARD_NODE_HEIGHT,
  BOARD_NODE_WIDTH,
  BOARD_NODE_MAX_HEIGHT,
  BOARD_NODE_MAX_WIDTH,
  BOARD_NODE_MIN_HEIGHT,
  BOARD_NODE_MIN_WIDTH,
  CANVAS_DIM_CLASS,
  CANVAS_PAUSED_CLASS,
  CLOUD_SOURCE_HANDLE,
  CLOUD_TARGET_HANDLE,
  NODE_DROP_HANDLE,
  TAG_CENTROID_OFFSET_Y,
  boardEdgeId,
  boardIdFromNodeId,
  boardNodeId,
  isBoardEdgeId,
  parseBoardEdgeId,
  isBoardNodeId,
  isRegionNodeId,
  NODE_COVER_OPACITY_DEFAULT,
  PROJECT_NODE_MAX_SIZE,
  PROJECT_NODE_MIN_SIZE,
  pruneBoardPending,
  pruneBoardSizePending,
  pruneEdgeOverrides,
  pruneSizePending,
  toBoardEdges,
  toBoardNodes,
  mergeNodes,
  pruneRegionOverrides,
  pruneRegionPending,
  pruneTagPending,
  prunePending,
  regionIdFromNodeId,
  regionNodeId,
  toRegionNodes,
  REGION_MIN_SIDE,
  REGION_NODE_Z_INDEX,
  tagIdFromNodeId,
  tagNodeId,
  nameEdges,
  toFlowEdges,
  toFlowNodes,
  toTagEdges,
  toTagNodes,
  type CanvasNodeType,
  type CloudNodeType,
  type RegionNodeType,
} from "./graph-to-flow";

const project = (over: Partial<ProjectRow> = {}): ProjectRow => ({
  id: "p1",
  slug: "p1",
  name: "Projeto",
  summary: null,
  context_md: "",
  goals_md: "",
  cover_opacity: 0.35,
  node_size: null,
  phase: "idea",
  phase_note: null,
  phase_updated_at: null,
  phase_updated_by: null,
  status: "active",
  position_x: 10,
  position_y: 20,
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-01T00:00:00Z",
  archived_at: null,
  cover_path: null,
  cover_thumb_path: null,
  ...over,
});

const stats = (id: string, over: Partial<ProjectStats> = {}): ProjectStats => ({
  project_id: id,
  pending_count: 0,
  hitl_count: 0,
  ai_working_count: 0,
  highest_priority: null,
  nearest_deadline: null,
  done_count: 0,
  archived_count: 0,
  ...over,
});

const edge = (over: Partial<ProjectEdgeRow> = {}): ProjectEdgeRow => ({
  id: "e1",
  source_id: "p1",
  target_id: "p2",
  kind: "relates_to",
  label: null,
  style: {},
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-01T00:00:00Z",
  ...over,
});

describe("toFlowNodes", () => {
  it("maps position columns onto the flow position and never lets a cloud be deleted", () => {
    const [node] = toFlowNodes([project()], { p1: stats("p1") });

    expect(node?.type).toBe("cloud");
    expect(node?.position).toEqual({ x: 10, y: 20 });
    expect(node?.deletable).toBe(false);
  });

  it("prefers an optimistic pending position over the persisted one", () => {
    const pending = new Map([["p1", { x: 500, y: 600 }]]);
    const [node] = toFlowNodes([project()], { p1: stats("p1") }, pending);

    expect(node?.position).toEqual({ x: 500, y: 600 });
  });

  it("falls back to empty stats when the snapshot has no row for a project", () => {
    const [node] = toFlowNodes([project()], {});
    expect(node?.data.stats.pending_count).toBe(0);
  });

  // The bucket is private (`20260916000020_covers_private.sql`): the only cover URL a node can
  // carry is the one the loader signed into `GraphSnapshot.coverUrls`.
  it("takes the cover URL from the snapshot's signed map, keyed by project id", () => {
    const signed = "https://project.supabase.co/storage/v1/object/sign/c.webp?token=abc";
    const [node] = toFlowNodes([project()], { p1: stats("p1") }, new Map(), {
      coverUrls: { p1: signed },
    });

    expect(node?.data.coverThumbUrl).toBe(signed);
  });

  it("has no cover URL when the map has no entry, even with a path on the row", () => {
    const row = project({ cover_thumb_path: "projects/p1/cover.thumb.webp" });

    expect(toFlowNodes([row], {})[0]?.data.coverThumbUrl).toBeNull();
    expect(
      toFlowNodes([row], {}, new Map(), { coverUrls: { other: "https://x" } })[0]?.data
        .coverThumbUrl,
    ).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Node style                                                        */
/* -------------------------------------------------------------------------- */

describe("toFlowNodes — the size override", () => {
  // docs/03 §3: `160 + clamp(pending_count, 0, 40) * 4`. 10 open tasks is a 200 px cloud.
  it("keeps the workload-driven size while `node_size` is null", () => {
    const [node] = toFlowNodes([project()], { p1: stats("p1", { pending_count: 10 }) });

    expect(node?.width).toBe(200);
    expect(node?.height).toBe(200);
  });

  it("lets a stored `node_size` overrule the workload, on both sides (a cloud is square)", () => {
    const [node] = toFlowNodes([project({ node_size: 480 })], {
      p1: stats("p1", { pending_count: 10 }),
    });

    expect(node?.width).toBe(480);
    expect(node?.height).toBe(480);
  });

  it("prefers an optimistic pending size over the stored one", () => {
    const [node] = toFlowNodes([project({ node_size: 480 })], { p1: stats("p1") }, new Map(), {
      pendingSizes: new Map([["p1", 300]]),
    });

    expect(node?.width).toBe(300);
  });

  // The `check` constraints in `20260917000025_node_style.sql` say the same thing; this keeps a
  // row written by anything else (an importer, a hand-run UPDATE) from producing an unclickable
  // node or one the size of a district.
  it("clamps an out-of-range override into the resizer's range", () => {
    expect(toFlowNodes([project({ node_size: 10 })], {})[0]?.width).toBe(PROJECT_NODE_MIN_SIZE);
    expect(toFlowNodes([project({ node_size: 9999 })], {})[0]?.width).toBe(PROJECT_NODE_MAX_SIZE);
  });

  it("carries the cover opacity into node data, defaulting to the column default", () => {
    expect(toFlowNodes([project({ cover_opacity: 0.8 })], {})[0]?.data.coverOpacity).toBe(0.8);
    expect(toFlowNodes([project()], {})[0]?.data.coverOpacity).toBe(NODE_COVER_OPACITY_DEFAULT);
  });
});

describe("toFlowNodes / toBoardNodes — paused nodes", () => {
  it("marks a paused project with the paused class and leaves an active one bare", () => {
    expect(toFlowNodes([project({ status: "paused" })], {})[0]?.className).toBe(
      CANVAS_PAUSED_CLASS,
    );
    expect(toFlowNodes([project()], {})[0]?.className).toBeUndefined();
  });

  it("keeps a paused node fully interactive — it is quiet, not gone", () => {
    const [node] = toFlowNodes([project({ status: "paused" })], {});

    expect(node?.deletable).toBe(false);
    expect(node?.hidden).toBeUndefined();
    expect(node?.selectable).toBeUndefined();
  });

  it("carries both classes when a paused node is also outside the active filter", () => {
    const [node] = toFlowNodes([project({ status: "paused" })], {}, new Map(), {
      dimmedIds: new Set(["p1"]),
    });

    expect(node?.className).toBe(`${CANVAS_DIM_CLASS} ${CANVAS_PAUSED_CLASS}`);
  });

  it("marks a paused board too", () => {
    const board = makeBoard({ id: boardId(1), status: "paused" });

    expect(toBoardNodes([board], [], [])[0]?.className).toBe(CANVAS_PAUSED_CLASS);
    expect(toBoardNodes([makeBoard({ id: boardId(1) })], [], [])[0]?.className).toBeUndefined();
  });
});

describe("toBoardNodes — the size override", () => {
  it("keeps the 240×140 card while both columns are null", () => {
    const [node] = toBoardNodes([makeBoard({ id: boardId(1) })], [], []);

    expect(node?.width).toBe(BOARD_NODE_WIDTH);
    expect(node?.height).toBe(BOARD_NODE_HEIGHT);
  });

  // Two independent ranges, not a locked ratio: a board is a title over a group and is often
  // deliberately wide and short.
  it("takes each stored side on its own", () => {
    const board = makeBoard({ id: boardId(1), node_width: 600, node_height: null });
    const [node] = toBoardNodes([board], [], []);

    expect(node?.width).toBe(600);
    expect(node?.height).toBe(BOARD_NODE_HEIGHT);
  });

  it("prefers an optimistic pending size and clamps anything out of range", () => {
    const board = makeBoard({ id: boardId(1), node_width: 5, node_height: 5000 });

    const [clamped] = toBoardNodes([board], [], []);
    expect(clamped?.width).toBe(BOARD_NODE_MIN_WIDTH);
    expect(clamped?.height).toBe(BOARD_NODE_MAX_HEIGHT);

    const [pendingNode] = toBoardNodes([board], [], [], new Map(), {
      pendingSizes: new Map([[boardId(1), { width: 320, height: 200 }]]),
    });
    expect(pendingNode?.width).toBe(320);
    expect(pendingNode?.height).toBe(200);
  });

  it("carries the image opacity into node data", () => {
    const board = makeBoard({ id: boardId(1), image_opacity: 0.9 });

    expect(toBoardNodes([board], [], [])[0]?.data.imageOpacity).toBe(0.9);
    expect(toBoardNodes([makeBoard({ id: boardId(1) })], [], [])[0]?.data.imageOpacity).toBe(
      NODE_COVER_OPACITY_DEFAULT,
    );
  });

  it("never offers a board narrower than the resizer's floor", () => {
    expect(BOARD_NODE_MIN_WIDTH).toBeLessThan(BOARD_NODE_MAX_WIDTH);
    expect(BOARD_NODE_MIN_HEIGHT).toBeLessThan(BOARD_NODE_MAX_HEIGHT);
  });
});

describe("pruneSizePending / pruneBoardSizePending", () => {
  it("retires a project override the row has caught up with and keeps the rest", () => {
    const pending = new Map([
      ["p1", 320],
      ["p2", 400],
    ]);

    const next = pruneSizePending(pending, [
      project({ id: "p1", node_size: 320 }),
      project({ id: "p2", node_size: 240 }),
    ]);

    expect(next.has("p1")).toBe(false);
    expect(next.get("p2")).toBe(400);
  });

  it("returns the same map when nothing has landed", () => {
    const pending = new Map([["p1", 320]]);
    expect(pruneSizePending(pending, [project({ node_size: null })])).toBe(pending);
    expect(pruneSizePending(new Map(), [project()])).toEqual(new Map());
  });

  // Both sides have to agree: a board whose width landed but whose height has not is still mid
  // round trip, and dropping the override then would snap the card half-back.
  it("retires a board override only when both sides match the row", () => {
    const pending = new Map([[boardId(1), { width: 400, height: 300 }]]);

    const half = pruneBoardSizePending(pending, [
      makeBoard({ id: boardId(1), node_width: 400, node_height: null }),
    ]);
    expect(half.has(boardId(1))).toBe(true);

    const landed = pruneBoardSizePending(pending, [
      makeBoard({ id: boardId(1), node_width: 400, node_height: 300 }),
    ]);
    expect(landed.has(boardId(1))).toBe(false);
  });
});

describe("mergeNodes", () => {
  const base = toFlowNodes([project()], { p1: stats("p1") });

  it("returns the same array when nothing changed", () => {
    const current = toFlowNodes([project()], { p1: base[0]!.data.stats });
    const merged = mergeNodes(current, toFlowNodes([project()], { p1: current[0]!.data.stats }));

    expect(merged).toBe(current);
  });

  it("keeps selection and measured state across a snapshot update", () => {
    const current: CloudNodeType[] = [
      { ...base[0]!, selected: true, measured: { width: 200, height: 200 } },
    ];
    const next = toFlowNodes([project({ name: "Renomeado" })], { p1: stats("p1") });

    const [merged] = mergeNodes(current, next);
    expect(merged?.selected).toBe(true);
    expect(merged?.measured).toEqual({ width: 200, height: 200 });
    expect(merged?.data.name).toBe("Renomeado");
  });

  it("keeps the live position of a node the user is dragging", () => {
    const current: CloudNodeType[] = [
      { ...base[0]!, dragging: true, position: { x: 999, y: 999 } },
    ];
    const [merged] = mergeNodes(current, toFlowNodes([project()], { p1: stats("p1") }));

    expect(merged?.position).toEqual({ x: 999, y: 999 });
  });

  it("adopts a server position for a node that is not being dragged", () => {
    const current: CloudNodeType[] = [{ ...base[0]!, position: { x: 1, y: 1 } }];
    const [merged] = mergeNodes(current, toFlowNodes([project()], { p1: stats("p1") }));

    expect(merged?.position).toEqual({ x: 10, y: 20 });
  });

  it("adds and removes nodes", () => {
    const next = toFlowNodes([project(), project({ id: "p2", slug: "p2" })], {
      p1: stats("p1"),
      p2: stats("p2"),
    });

    expect(mergeNodes(base, next)).toHaveLength(2);
    expect(mergeNodes(next, base)).toHaveLength(1);
  });
});

describe("prunePending", () => {
  it("drops an override the server has caught up with, and keeps the rest", () => {
    const pending = new Map([
      ["p1", { x: 10, y: 20 }],
      ["p2", { x: 77, y: 88 }],
    ]);
    const pruned = prunePending(pending, [project(), project({ id: "p2", slug: "p2" })]);

    expect(pruned.has("p1")).toBe(false);
    expect(pruned.get("p2")).toEqual({ x: 77, y: 88 });
  });

  it("returns the same map when there is nothing to prune", () => {
    const pending = new Map([["p1", { x: 1, y: 2 }]]);
    expect(prunePending(pending, [project()])).toBe(pending);
  });
});

describe("toFlowEdges — docs/03 §3", () => {
  it("draws depends_on as a dashed teal-dim bezier with an arrow", () => {
    const [flow] = toFlowEdges([edge({ kind: "depends_on" })]);

    // Still the smooth bezier, now drawn by `EditableEdge` so it can carry a label.
    expect(flow?.type).toBe(EDITABLE_EDGE_TYPE);
    expect(flow?.style?.stroke).toBe("#059e8c");
    expect(flow?.style?.strokeDasharray).toBe("6 5");
    expect(flow?.markerEnd).toBeDefined();
  });

  it("draws blocks as solid terracotta and relates_to as faint white", () => {
    const [blocks] = toFlowEdges([edge({ kind: "blocks" })]);
    expect(blocks?.style?.stroke).toBe("#e2725b");
    expect(blocks?.style?.strokeDasharray).toBeUndefined();
    expect(blocks?.markerEnd).toBeUndefined();

    const [relates] = toFlowEdges([edge({ kind: "relates_to" })]);
    expect(relates?.style?.stroke).toBe("#ffffff");
    expect(relates?.style?.strokeOpacity).toBe(0.18);
  });

  // A cloud now has two target handles (the rim dot and the full-size `drop` box), so
  // an edge that left the choice to React Flow could be drawn out of the cloud's centre.
  it("anchors every edge to the fixed out → in handles, never to the drop box", () => {
    const [flow] = toFlowEdges([edge()]);

    expect(flow?.sourceHandle).toBe(CLOUD_SOURCE_HANDLE);
    expect(flow?.targetHandle).toBe(CLOUD_TARGET_HANDLE);
    expect(flow?.targetHandle).not.toBe(NODE_DROP_HANDLE);
  });

  it("paints a selected edge teal", () => {
    const [flow] = toFlowEdges([edge()], { selectedIds: new Set(["e1"]) });

    expect(flow?.selected).toBe(true);
    expect(flow?.style?.stroke).toBe("#07e7cc");
  });

  it("hides optimistically removed edges", () => {
    expect(toFlowEdges([edge()], { removedIds: new Set(["e1"]) })).toHaveLength(0);
  });
});

describe("node sizing", () => {
  it("declares the docs/03 §3 size on the node so React Flow never measures a cloud", () => {
    const [node] = toFlowNodes([project()], {
      p1: stats("p1", { pending_count: 10, highest_priority: "low" }),
    });

    expect(node?.width).toBe(200);
    expect(node?.height).toBe(200);
  });

  it("carries a new size through a merge", () => {
    const current = toFlowNodes([project()], { p1: stats("p1") });
    const next = toFlowNodes([project()], {
      p1: stats("p1", { pending_count: 5, highest_priority: "high" }),
    });

    expect(mergeNodes(current, next)[0]?.width).toBe(180);
  });
});

/* -------------------------------------------------------------------------- */
/* Tag nodes and tag edges                                            */
/* -------------------------------------------------------------------------- */

const TAG_A = "ta";
const TAG_B = "tb";

const cliente = makeTag({ id: TAG_A, name: "Cliente", slug: "cliente" });
const interno = makeTag({ id: TAG_B, name: "Interno", slug: "interno", colour: "orange" });

const p1 = project({ id: "p1", position_x: 100, position_y: 200 });
const p2 = project({ id: "p2", position_x: 300, position_y: 400 });

describe("tag node ids", () => {
  it("namespaces a tag id so a project id can never be mistaken for one", () => {
    expect(tagNodeId("ta")).toBe("tag:ta");
    expect(tagIdFromNodeId("tag:ta")).toBe("ta");
    expect(tagIdFromNodeId("p1")).toBeNull();
  });
});

describe("toTagNodes", () => {
  it("renders one non-connectable, non-deletable pill per tag with its project count", () => {
    const nodes = toTagNodes(
      [cliente, interno],
      [makeProjectTag("p1", TAG_A), makeProjectTag("p2", TAG_A)],
      [p1, p2],
    );

    expect(nodes).toHaveLength(2);
    expect(nodes[0]?.id).toBe("tag:ta");
    expect(nodes[0]?.type).toBe("tag");
    expect(nodes[0]?.connectable).toBe(false);
    expect(nodes[0]?.deletable).toBe(false);
    expect(nodes[0]?.data.projectCount).toBe(2);
    // A tag no project wears is still a node of its own.
    expect(nodes[1]?.data.projectCount).toBe(0);
  });

  it("falls back to the centroid of its projects when position was never written", () => {
    const [node] = toTagNodes(
      [cliente],
      [makeProjectTag("p1", TAG_A), makeProjectTag("p2", TAG_A)],
      [p1, p2],
    );

    // centroid of (100,200) and (300,400), lifted clear of the clouds.
    expect(node?.position).toEqual({ x: 200, y: 300 + TAG_CENTROID_OFFSET_Y });
  });

  it("uses the stored position when there is one, and a pending drag over both", () => {
    const placed = makeTag({ id: TAG_A, slug: "cliente", position: { x: 10, y: 20 } });

    expect(toTagNodes([placed], [], [])[0]?.position).toEqual({ x: 10, y: 20 });
    expect(toTagNodes([placed], [], [], new Map([[TAG_A, { x: 99, y: 98 }]]))[0]?.position).toEqual(
      { x: 99, y: 98 },
    );
  });

  it("lands on the origin when nothing links the tag", () => {
    expect(toTagNodes([cliente], [], [p1])[0]?.position).toEqual({ x: 0, y: 0 });
  });

  it("marks the active tag and dims every other one", () => {
    const nodes = toTagNodes([cliente, interno], [], [], new Map(), { activeSlug: "cliente" });

    expect(nodes[0]?.data.active).toBe(true);
    expect(nodes[0]?.className).toBeUndefined();
    expect(nodes[1]?.data.active).toBe(false);
    expect(nodes[1]?.className).toBe(CANVAS_DIM_CLASS);
  });
});

describe("toFlowNodes — tag highlight", () => {
  it("dims exactly the clouds the filter names", () => {
    const [a, b] = toFlowNodes([p1, p2], { p1: stats("p1"), p2: stats("p2") }, new Map(), {
      dimmedIds: new Set(["p2"]),
    });

    expect(a?.className).toBeUndefined();
    expect(b?.className).toBe(CANVAS_DIM_CLASS);
  });

  it("re-folds a className change through mergeNodes", () => {
    const before = toFlowNodes([p1], { p1: stats("p1") });
    const after = toFlowNodes([p1], { p1: stats("p1") }, new Map(), {
      dimmedIds: new Set(["p1"]),
    });

    const merged = mergeNodes(before, after);
    expect(merged[0]?.className).toBe(CANVAS_DIM_CLASS);
  });
});

describe("pruneTagPending", () => {
  it("drops an override the server has caught up with and keeps the rest", () => {
    const pending = new Map([
      [TAG_A, { x: 10, y: 20 }],
      [TAG_B, { x: 30, y: 40 }],
    ]);
    const saved = makeTag({ id: TAG_A, slug: "cliente", position: { x: 10, y: 20 } });

    const next = pruneTagPending(pending, [saved]);
    expect(next.has(TAG_A)).toBe(false);
    expect(next.get(TAG_B)).toEqual({ x: 30, y: 40 });
  });
});

describe("toTagEdges", () => {
  it("derives one faint dashed edge per link, neither selectable nor deletable", () => {
    const [edge] = toTagEdges([cliente], [makeProjectTag("p1", TAG_A)]);

    expect(edge?.id).toBe("tagedge:ta:p1");
    expect(edge?.source).toBe("tag:ta");
    expect(edge?.target).toBe("p1");
    expect(edge?.selectable).toBe(false);
    expect(edge?.deletable).toBe(false);
    expect(edge?.style?.strokeDasharray).toBe("2 6");
    expect(Number(edge?.style?.strokeOpacity)).toBeLessThan(0.2);
  });

  it("brightens the active tag's edges and skips a link whose tag is gone", () => {
    const edges = toTagEdges(
      [cliente],
      [makeProjectTag("p1", TAG_A), makeProjectTag("p1", TAG_B)],
      { activeSlug: "cliente" },
    );

    expect(edges).toHaveLength(1);
    expect(Number(edges[0]?.style?.strokeOpacity)).toBeGreaterThan(0.2);
  });
});

/* -------------------------------------------------------------------------- */
/* Board nodes and edges                                              */
/* -------------------------------------------------------------------------- */

const BOARD = boardId(1);
const OTHER_BOARD = boardId(2);

const studio = makeBoard({ id: BOARD, title: "Studio", slug: "studio" });

describe("toBoardNodes", () => {
  it("renders one 240x140 card per board, with the member count", () => {
    const projects = [project({ id: "p1" }), project({ id: "p2" })];
    const nodes = toBoardNodes(
      [studio],
      [makeBoardProject(BOARD, "p1"), makeBoardProject(BOARD, "p2")],
      projects,
    );

    expect(nodes).toHaveLength(1);
    expect(nodes[0]?.id).toBe(boardNodeId(BOARD));
    expect(nodes[0]?.type).toBe("board");
    expect(nodes[0]?.width).toBe(BOARD_NODE_WIDTH);
    expect(nodes[0]?.height).toBe(BOARD_NODE_HEIGHT);
    expect(nodes[0]?.data.projectCount).toBe(2);
    expect(nodes[0]?.data.title).toBe("Studio");
    // Membership is also written by dragging a wire out of the card.
    expect(nodes[0]?.connectable).toBe(true);
    expect(nodes[0]?.deletable).toBe(false);
  });

  it("keeps a board that groups nothing — a title card is a node of its own", () => {
    expect(toBoardNodes([studio], [], [])).toHaveLength(1);
  });

  it("places an unplaced board at the centroid of its members, lifted clear of them", () => {
    const projects = [
      project({ id: "p1", position_x: 0, position_y: 0 }),
      project({ id: "p2", position_x: 100, position_y: 200 }),
    ];
    const nodes = toBoardNodes(
      [studio],
      [makeBoardProject(BOARD, "p1"), makeBoardProject(BOARD, "p2")],
      projects,
    );

    expect(nodes[0]?.position).toEqual({ x: 50, y: 100 + BOARD_CENTROID_OFFSET_Y });
  });

  it("falls back to the origin when a board has no member to be near", () => {
    expect(toBoardNodes([studio], [], [])[0]?.position).toEqual({ x: 0, y: 0 });
  });

  it("prefers the stored position over the centroid, and a pending drag over both", () => {
    const projects = [project({ id: "p1", position_x: 0, position_y: 0 })];
    const placed = makeBoard({ id: BOARD, slug: "studio", position: { x: 5, y: 6 } });

    const stored = toBoardNodes([placed], [makeBoardProject(BOARD, "p1")], projects);
    expect(stored[0]?.position).toEqual({ x: 5, y: 6 });

    const dragged = toBoardNodes(
      [placed],
      [makeBoardProject(BOARD, "p1")],
      projects,
      new Map([[BOARD, { x: 9, y: 9 }]]),
    );
    expect(dragged[0]?.position).toEqual({ x: 9, y: 9 });
  });

  it("only counts members the snapshot actually renders", () => {
    const nodes = toBoardNodes(
      [studio],
      [makeBoardProject(BOARD, "p1"), makeBoardProject(BOARD, "gone")],
      [project({ id: "p1" })],
    );

    expect(nodes[0]?.data.projectCount).toBe(1);
  });

  it("marks the focused board active and dims every other card", () => {
    const nodes = toBoardNodes(
      [studio, makeBoard({ id: OTHER_BOARD, slug: "2026" })],
      [],
      [],
      undefined,
      {
        activeSlug: "studio",
      },
    );

    expect(nodes[0]?.data.active).toBe(true);
    expect(nodes[0]?.className).toBeUndefined();
    expect(nodes[1]?.data.active).toBe(false);
    expect(nodes[1]?.className).toBe(CANVAS_DIM_CLASS);
  });

  it("dims every board while a tag filter owns the focus", () => {
    const nodes = toBoardNodes([studio], [], [], undefined, { dimmed: true });
    expect(nodes[0]?.className).toBe(CANVAS_DIM_CLASS);
  });

  it("carries the signed image URL through, or null", () => {
    const withImage = toBoardNodes([studio], [], [], undefined, {
      imageUrls: { [BOARD]: "https://storage.test/board?token=t" },
    });
    expect(withImage[0]?.data.imageUrl).toBe("https://storage.test/board?token=t");
    expect(toBoardNodes([studio], [], [])[0]?.data.imageUrl).toBeNull();
  });
});

describe("board node ids", () => {
  it("namespaces a board so it can never be mistaken for a project or a tag", () => {
    const id = boardNodeId(BOARD);
    expect(isBoardNodeId(id)).toBe(true);
    expect(isBoardNodeId(BOARD)).toBe(false);
    expect(boardIdFromNodeId(id)).toBe(BOARD);
    expect(boardIdFromNodeId(BOARD)).toBeNull();
  });
});

describe("pruneBoardPending", () => {
  it("retires an override the server has caught up with and keeps the rest", () => {
    const pending = new Map([
      [BOARD, { x: 5, y: 6 }],
      [OTHER_BOARD, { x: 1, y: 1 }],
    ]);

    const next = pruneBoardPending(pending, [
      makeBoard({ id: BOARD, position: { x: 5, y: 6 } }),
      makeBoard({ id: OTHER_BOARD, position: { x: 0, y: 0 } }),
    ]);

    expect(next.has(BOARD)).toBe(false);
    expect(next.get(OTHER_BOARD)).toEqual({ x: 1, y: 1 });
  });

  it("returns the same map when nothing changed", () => {
    const pending = new Map([[BOARD, { x: 5, y: 6 }]]);
    expect(pruneBoardPending(pending, [makeBoard({ id: BOARD })])).toBe(pending);
  });
});

describe("board edge ids", () => {
  it("encodes the membership pair, because `board_projects` has no surrogate key", () => {
    const id = boardEdgeId(BOARD, "p1");

    expect(id).toBe(`board-edge:${BOARD}:p1`);
    expect(isBoardEdgeId(id)).toBe(true);
    expect(parseBoardEdgeId(id)).toEqual({ boardId: BOARD, projectId: "p1" });
  });

  it("answers null for a project edge id, a tag edge id and a malformed pair", () => {
    expect(parseBoardEdgeId("some-uuid")).toBeNull();
    expect(parseBoardEdgeId("tagedge:t1:p1")).toBeNull();
    expect(parseBoardEdgeId("board-edge:no-colon")).toBeNull();
    expect(parseBoardEdgeId(`board-edge:${BOARD}:`)).toBeNull();
    expect(parseBoardEdgeId("board-edge::p1")).toBeNull();
  });
});

describe("toBoardEdges", () => {
  it("draws one dashed, cuttable edge per membership, in the board colour", () => {
    const edges = toBoardEdges(
      [makeBoard({ id: BOARD, slug: "studio", colour: "orange" })],
      [makeBoardProject(BOARD, "p1")],
    );

    expect(edges).toHaveLength(1);
    expect(edges[0]?.id).toBe(boardEdgeId(BOARD, "p1"));
    expect(isBoardEdgeId(edges[0]!.id)).toBe(true);
    expect(edges[0]?.source).toBe(boardNodeId(BOARD));
    expect(edges[0]?.target).toBe("p1");
    // The wire is created by a drag, so it has to be cuttable by the same gesture.
    expect(edges[0]?.selectable).toBe(true);
    expect(edges[0]?.deletable).toBe(true);
    // The spoke no longer forces itself into the tab order; the canvas decides
    // (`edgesFocusable={false}`).
    expect(edges[0]?.focusable).toBeUndefined();
    expect(edges[0]?.selected).toBe(false);
    expect(edges[0]?.style?.stroke).toBe("#ff8c42");
    expect(edges[0]?.style?.strokeDasharray).toBe("10 6");
  });

  it("brightens the focused board's edges and leaves the others faint", () => {
    const edges = toBoardEdges(
      [studio, makeBoard({ id: OTHER_BOARD, slug: "2026" })],
      [makeBoardProject(BOARD, "p1"), makeBoardProject(OTHER_BOARD, "p2")],
      { activeSlug: "studio" },
    );

    expect(Number(edges[0]?.style?.strokeOpacity)).toBeGreaterThan(
      Number(edges[1]?.style?.strokeOpacity),
    );
  });

  it("paints a selected membership Teal, keeping the docs/03 dash", () => {
    const edges = toBoardEdges([studio], [makeBoardProject(BOARD, "p1")], {
      selectedIds: new Set([boardEdgeId(BOARD, "p1")]),
    });

    expect(edges[0]?.selected).toBe(true);
    expect(edges[0]?.style?.stroke).toBe("#07e7cc");
    expect(edges[0]?.style?.strokeDasharray).toBe("10 6");
  });

  it("draws a pending link the snapshot has not confirmed yet", () => {
    const edges = toBoardEdges([studio], [], {
      pendingIds: new Set([boardEdgeId(BOARD, "p1")]),
    });

    expect(edges).toHaveLength(1);
    expect(edges[0]?.target).toBe("p1");
  });

  it("never doubles a pending link the snapshot has since confirmed", () => {
    const edges = toBoardEdges([studio], [makeBoardProject(BOARD, "p1")], {
      pendingIds: new Set([boardEdgeId(BOARD, "p1")]),
    });

    expect(edges).toHaveLength(1);
  });

  it("hides a link whose delete is still in flight, pending or not", () => {
    const removedIds = new Set([boardEdgeId(BOARD, "p1")]);

    expect(toBoardEdges([studio], [makeBoardProject(BOARD, "p1")], { removedIds })).toEqual([]);
    expect(toBoardEdges([studio], [], { removedIds, pendingIds: removedIds })).toEqual([]);
  });

  it("skips a membership whose board is not in the snapshot", () => {
    expect(toBoardEdges([], [makeBoardProject(BOARD, "p1")])).toEqual([]);
  });
});

describe("mergeNodes — mixed node types", () => {
  it("never folds a board into a cloud of the same index", () => {
    const cloud = toFlowNodes([project({ id: "p1" })], {})[0]!;
    const board = toBoardNodes([studio], [], [])[0]!;

    const merged = mergeNodes<CanvasNodeType>([cloud], [board]);
    expect(merged[0]?.type).toBe("board");
  });
});

/* -------------------------------------------------------------------------- */
/* Editable lines                                                     */
/* -------------------------------------------------------------------------- */

describe("toFlowEdges — text and style", () => {
  it("draws the label when there is text and the toggle is not off", () => {
    const [flow] = toFlowEdges([edge({ label: "fornece" })]);
    expect(flow?.label).toBe("fornece");
  });

  it("draws no label for null, empty or whitespace-only text", () => {
    expect(toFlowEdges([edge({ label: null })])[0]?.label).toBeUndefined();
    expect(toFlowEdges([edge({ label: "" })])[0]?.label).toBeUndefined();
    expect(toFlowEdges([edge({ label: "   " })])[0]?.label).toBeUndefined();
  });

  it("hides the text when show_label is off, without touching the column", () => {
    const [flow] = toFlowEdges([edge({ label: "fornece", style: { show_label: false } })]);
    expect(flow?.label).toBeUndefined();
  });

  it("applies the stored style over the kind default", () => {
    const [flow] = toFlowEdges([
      edge({ kind: "relates_to", style: { colour: "orange", width: 3, dash: "dotted" } }),
    ]);

    expect(flow?.style?.stroke).toBe("#ff8c42");
    expect(flow?.style?.strokeWidth).toBe(3);
    expect(flow?.style?.strokeDasharray).toBe("1 5");
  });

  it("ignores a style column it cannot read, falling back to docs/03 §3", () => {
    const [flow] = toFlowEdges([edge({ kind: "blocks", style: { colour: "hotpink" } })]);
    expect(flow?.style?.stroke).toBe("#e2725b");
  });

  it("previews an unsaved edit and repaints the arrow with it", () => {
    const [flow] = toFlowEdges([edge({ kind: "relates_to", label: "antigo" })], {
      overrides: new Map([
        ["e1", { kind: "depends_on" as const, label: "novo", style: { colour: "teal" as const } }],
      ]),
    });

    expect(flow?.label).toBe("novo");
    expect(flow?.style?.stroke).toBe("#07e7cc");
    // `depends_on` is the one kind with an arrow, and the preview has to grow one.
    expect(flow?.markerEnd).toBeDefined();
  });

  it("lets a preview clear the text with an explicit null", () => {
    const [flow] = toFlowEdges([edge({ label: "antigo" })], {
      overrides: new Map([["e1", { label: null }]]),
    });
    expect(flow?.label).toBeUndefined();
  });

  it("widens a selected edge by the same half pixel it always did", () => {
    const [flow] = toFlowEdges([edge()], { selectedIds: new Set(["e1"]) });
    expect(flow?.style?.strokeWidth).toBe(2);
  });
});

describe("toBoardEdges — text and style", () => {
  const board = makeBoard({ id: BOARD, slug: "studio", colour: "orange" });

  it("names a spoke from board_projects.label", () => {
    const [flow] = toBoardEdges([board], [makeBoardProject(BOARD, "p1", { label: "agrupa" })]);
    expect(flow?.label).toBe("agrupa");
  });

  it("hides the spoke text when the toggle is off", () => {
    const [flow] = toBoardEdges(
      [board],
      [makeBoardProject(BOARD, "p1", { label: "agrupa", style: { show_label: false } })],
    );
    expect(flow?.label).toBeUndefined();
  });

  it("keeps the board colour until the owner overrules it on this one line", () => {
    const [plain] = toBoardEdges([board], [makeBoardProject(BOARD, "p1")]);
    expect(plain?.style?.stroke).toBe("#ff8c42");
    expect(plain?.style?.strokeDasharray).toBe("10 6");
    expect(plain?.style?.strokeWidth).toBe(2);

    const [styled] = toBoardEdges(
      [board],
      [makeBoardProject(BOARD, "p1", { style: { colour: "teal", dash: "solid", width: 1 } })],
    );
    expect(styled?.style?.stroke).toBe("#07e7cc");
    expect(styled?.style?.strokeDasharray).toBeUndefined();
    expect(styled?.style?.strokeWidth).toBe(1);
  });

  it("previews an unsaved spoke edit", () => {
    const [flow] = toBoardEdges([board], [makeBoardProject(BOARD, "p1")], {
      overrides: new Map([[boardEdgeId(BOARD, "p1"), { label: "fornece" }]]),
    });
    expect(flow?.label).toBe("fornece");
  });

  it("draws an optimistic spoke with no text and the default paint", () => {
    const [flow] = toBoardEdges([board], [], {
      pendingIds: new Set([boardEdgeId(BOARD, "p1")]),
    });
    expect(flow?.label).toBeUndefined();
    expect(flow?.style?.strokeDasharray).toBe("10 6");
  });
});

describe("pruneEdgeOverrides", () => {
  const OVERRIDE = { kind: "blocks" as const, label: "trava", style: { width: 2 as const } };

  it("keeps a preview the snapshot has not caught up with", () => {
    const overrides = new Map([["e1", OVERRIDE]]);
    expect(pruneEdgeOverrides(overrides, [edge()], [])).toBe(overrides);
  });

  it("retires a preview the server has confirmed", () => {
    const overrides = new Map([["e1", OVERRIDE]]);
    const landed = edge({ kind: "blocks", label: "trava", style: { width: 2 } });
    expect(pruneEdgeOverrides(overrides, [landed], []).size).toBe(0);
  });

  it("treats null, empty and whitespace text as the same landing", () => {
    const overrides = new Map([["e1", { label: null }]]);
    expect(pruneEdgeOverrides(overrides, [edge({ label: "  " })], []).size).toBe(0);
  });

  it("retires a preview whose line is no longer on the canvas", () => {
    const overrides = new Map([["e1", OVERRIDE]]);
    expect(pruneEdgeOverrides(overrides, [], []).size).toBe(0);
  });

  it("keys a board spoke on the composite pair", () => {
    const id = boardEdgeId(BOARD, "p1");
    const overrides = new Map([[id, { label: "agrupa" }]]);

    expect(pruneEdgeOverrides(overrides, [], [makeBoardProject(BOARD, "p1")])).toBe(overrides);
    expect(
      pruneEdgeOverrides(overrides, [], [makeBoardProject(BOARD, "p1", { label: "agrupa" })]).size,
    ).toBe(0);
  });

  it("is a no-op on an empty map", () => {
    const empty = new Map();
    expect(pruneEdgeOverrides(empty, [edge()], [])).toBe(empty);
  });
});

/* -------------------------------------------------------------------------- */
/* Regions                                                            */
/* -------------------------------------------------------------------------- */

const REGION_A = regionId(1);
const REGION_B = regionId(2);

describe("region node ids", () => {
  it("round-trips, and never claims a project, tag or board id", () => {
    expect(regionNodeId(REGION_A)).toBe(`region:${REGION_A}`);
    expect(isRegionNodeId(regionNodeId(REGION_A))).toBe(true);
    expect(regionIdFromNodeId(regionNodeId(REGION_A))).toBe(REGION_A);

    expect(isRegionNodeId("p1")).toBe(false);
    expect(isRegionNodeId(tagNodeId("t1"))).toBe(false);
    expect(isRegionNodeId(boardNodeId(BOARD))).toBe(false);
    expect(regionIdFromNodeId("p1")).toBeNull();
  });
});

describe("toRegionNodes", () => {
  const studio = makeRegion({
    id: REGION_A,
    title: "Studio",
    x: 120,
    y: -40,
    width: 640,
    height: 400,
    colour: "orange",
    opacity: 0.3,
  });

  it("carries the geometry, the colour and the opacity", () => {
    const [node] = toRegionNodes([studio]);

    expect(node?.id).toBe(regionNodeId(REGION_A));
    expect(node?.type).toBe("region");
    expect(node?.position).toEqual({ x: 120, y: -40 });
    expect(node?.width).toBe(640);
    expect(node?.height).toBe(400);
    expect(node?.data).toEqual({
      regionId: REGION_A,
      title: "Studio",
      colour: "orange",
      opacity: 0.3,
    });
  });

  it("pins the z-index below every node, on the node *and* inline", () => {
    const [node] = toRegionNodes([studio]);

    // The inline copy is the one that survives `elevateNodesOnSelect` (+1000 when selected).
    expect(REGION_NODE_Z_INDEX).toBeLessThan(0);
    expect(node?.zIndex).toBe(REGION_NODE_Z_INDEX);
    expect(node?.style?.zIndex).toBe(REGION_NODE_Z_INDEX);
    // …and the fill is inert, so a click lands on the cloud inside the region, not on the box.
    expect(node?.style?.pointerEvents).toBe("none");
  });

  it("is deletable with the Delete key and never connectable", () => {
    const [node] = toRegionNodes([studio]);

    expect(node?.deletable).toBe(true);
    expect(node?.connectable).toBe(false);
    expect(node?.selectable).toBe(true);
  });

  it("orders by z_index, then created_at, then id — never by input order", () => {
    const front = makeRegion({ id: REGION_A, title: "Frente", z_index: 4 });
    const back = makeRegion({ id: REGION_B, title: "Trás", z_index: -1 });

    expect(toRegionNodes([front, back]).map((node) => node.data.title)).toEqual(["Trás", "Frente"]);
    expect(toRegionNodes([back, front]).map((node) => node.data.title)).toEqual(["Trás", "Frente"]);
  });

  it("never dims: a tag or board focus must not fade the backdrop it is standing on", () => {
    // `toRegionNodes` takes no `dimmed`/`activeSlug` option at all — the class can never appear.
    const [node] = toRegionNodes([studio]);
    expect(node?.className).toBeUndefined();
  });

  it("prefers the pending bounds of a drag or a resize over the row", () => {
    const pending = new Map([[REGION_A, { x: 0, y: 0, width: 900, height: 900 }]]);
    const [node] = toRegionNodes([studio], pending);

    expect(node?.position).toEqual({ x: 0, y: 0 });
    expect(node?.width).toBe(900);
    expect(node?.height).toBe(900);
  });

  it("previews a dialog override and hides a region whose delete is in flight", () => {
    const overrides = new Map([[REGION_A, { title: "Hotelaria", opacity: 0.5 }]]);
    const [previewed] = toRegionNodes([studio], new Map(), { overrides });

    expect(previewed?.data.title).toBe("Hotelaria");
    expect(previewed?.data.opacity).toBe(0.5);
    expect(previewed?.data.colour).toBe("orange"); // untouched keys still come from the row

    expect(toRegionNodes([studio], new Map(), { removedIds: new Set([REGION_A]) })).toHaveLength(0);
  });

  it("agrees with the SQL floor on the minimum side", () => {
    // `check (width >= 120)` in 20260916000023 and `<NodeResizer minWidth>` are this constant.
    expect(REGION_MIN_SIDE).toBe(120);
  });
});

describe("pruneRegionPending", () => {
  it("drops an override the server has caught up with and keeps the rest", () => {
    const row = makeRegion({ id: REGION_A, x: 10, y: 20, width: 300, height: 300 });
    const pending = new Map([
      [REGION_A, { x: 10, y: 20, width: 300, height: 300 }],
      [REGION_B, { x: 0, y: 0, width: 400, height: 400 }],
    ]);

    const next = pruneRegionPending(pending, [row]);

    expect(next.has(REGION_A)).toBe(false);
    expect(next.has(REGION_B)).toBe(true);
  });

  it("keeps an override the row has not caught up with, and is identity-stable", () => {
    const row = makeRegion({ id: REGION_A, x: 10, y: 20, width: 300, height: 300 });
    const pending = new Map([[REGION_A, { x: 10, y: 20, width: 300, height: 301 }]]);

    expect(pruneRegionPending(pending, [row])).toBe(pending);
  });
});

describe("pruneRegionOverrides", () => {
  it("retires a preview once the row matches it", () => {
    const row = makeRegion({ id: REGION_A, title: "Hotelaria", opacity: 0.5 });
    const overrides = new Map([[REGION_A, { title: "Hotelaria", opacity: 0.5 }]]);

    expect(pruneRegionOverrides(overrides, [row]).size).toBe(0);
  });

  it("keeps a preview the row has not caught up with", () => {
    const row = makeRegion({ id: REGION_A, title: "Studio", opacity: 0.12 });
    const overrides = new Map([[REGION_A, { title: "Hotelaria" }]]);

    expect(pruneRegionOverrides(overrides, [row])).toBe(overrides);
  });

  it("drops a preview whose region has gone away", () => {
    const overrides = new Map([[REGION_A, { title: "Hotelaria" }]]);
    expect(pruneRegionOverrides(overrides, []).size).toBe(0);
  });
});

describe("mergeNodes — a resized region", () => {
  it("takes the new size even when nothing else changed", () => {
    const before = toRegionNodes([makeRegion({ id: REGION_A, width: 480, height: 320 })]);
    const after = toRegionNodes([makeRegion({ id: REGION_A, width: 900, height: 600 })]);

    const merged = mergeNodes<RegionNodeType>(before, after);

    expect(merged).not.toBe(before);
    expect(merged[0]?.width).toBe(900);
    expect(merged[0]?.height).toBe(600);
  });

  it("keeps the same array when the region did not move, resize or change", () => {
    const before = toRegionNodes([makeRegion({ id: REGION_A })]);
    const after = toRegionNodes([makeRegion({ id: REGION_A })]);

    expect(mergeNodes<RegionNodeType>(before, after)).toBe(before);
  });
});

describe("node accessible names", () => {
  it("names a cloud with its title and its two counters", () => {
    const nodes = toFlowNodes([project({ name: "Alpha" })], {
      p1: stats("p1", { pending_count: 3, hitl_count: 1 }),
    });

    expect(nodes[0]?.ariaLabel).toBe("Alpha: 3 tarefas pendentes, 1 a aguardar resposta");
  });

  it("names a tag, a board and a region", () => {
    const [tag] = toTagNodes(
      [makeTag({ id: "t1", name: "infra", slug: "infra" })],
      [],
      [project()],
    );
    expect(tag?.ariaLabel).toBe("Etiqueta infra");

    const [board] = toBoardNodes(
      [makeBoard({ id: "b1", title: "Studio", slug: "studio" })],
      [],
      [project()],
    );
    expect(board?.ariaLabel).toBe("Quadro Studio");

    const [region] = toRegionNodes([makeRegion({ id: "r1", title: "Canto" })]);
    expect(region?.ariaLabel).toBe("Região Canto");
  });

  it("follows a rename through mergeNodes", () => {
    const before = toFlowNodes([project({ name: "Antes" })], {});
    const after = toFlowNodes([project({ name: "Depois" })], {});

    const merged = mergeNodes(before, after);

    expect(merged[0]?.ariaLabel).toBe("Depois: 0 tarefas pendentes, 0 a aguardar resposta");
  });
});

describe("nameEdges", () => {
  it("names both ends, never their ids", () => {
    const [edge] = nameEdges(
      [{ id: "e1", source: "a-id", target: "b-id" }],
      new Map([["a-id", "Obra"]]),
    );
    expect(edge?.ariaLabel).toBe("Ligação de Obra a algo escondido");
    expect(edge?.domAttributes).toEqual({ "aria-roledescription": "Ligação" });
  });
});
