import { describe, expect, it, vi } from "vitest";
import type { Connection } from "@xyflow/react";
import type { ActionResult, CreateEdgeResult } from "@/actions/projects";
import {
  ALREADY_MEMBER_MESSAGE,
  CONNECTION_RADIUS,
  boardConnection,
  connectNodes,
  isConnectable,
  normaliseConnection,
  splitEdgeCut,
} from "./connect";
import { CLOUD_BASE_SIZE, CLOUD_MAX_SIZE } from "./cloud-style";
import {
  BOARD_NODE_HEIGHT,
  CLOUD_SOURCE_HANDLE,
  CLOUD_TARGET_HANDLE,
  NODE_DROP_HANDLE,
  boardEdgeId,
  boardNodeId,
  regionNodeId,
  tagNodeId,
} from "./graph-to-flow";

const BOARD = "b1";
const OTHER_BOARD = "b2";

const connection = (over: Partial<Connection> = {}): Connection => ({
  source: "a",
  target: "b",
  sourceHandle: "out",
  targetHandle: "in",
  ...over,
});

const ok: CreateEdgeResult = { ok: true, id: "e1" };

const deps = (
  over: {
    edge?: CreateEdgeResult;
    link?: ActionResult;
    member?: boolean;
  } = {},
) => {
  const createEdge = vi.fn<(source: string, target: string) => Promise<CreateEdgeResult>>(
    async () => over.edge ?? ok,
  );
  const addProjectToBoard = vi.fn<(b: string, p: string) => Promise<ActionResult>>(
    async () => over.link ?? { ok: true },
  );
  const isBoardMember = vi.fn<(b: string, p: string) => boolean>(() => over.member === true);
  const onError = vi.fn<(message: string) => void>();
  const onNotice = vi.fn<(message: string) => void>();
  const onSuccess = vi.fn<() => void>();
  const rollback = vi.fn<() => void>();
  const onBoardLinkOptimistic = vi.fn(() => rollback);

  return {
    createEdge,
    addProjectToBoard,
    isBoardMember,
    onError,
    onNotice,
    onSuccess,
    onBoardLinkOptimistic,
    rollback,
  };
};

describe("isConnectable", () => {
  it("accepts two different projects", () => {
    expect(isConnectable(connection())).toBe(true);
  });

  it("refuses a cloud wired to itself — `connectionMode` is loose, so React Flow offers it", () => {
    expect(isConnectable(connection({ source: "a", target: "a" }))).toBe(false);
  });

  // `connectionRadius` is 160 flow units, so a tag pill floating next to a cloud is
  // well within reach of a drop; `project_edges` only ever links two projects.
  it("refuses a connection involving a tag node", () => {
    expect(isConnectable(connection({ target: tagNodeId("ta") }))).toBe(false);
    expect(isConnectable(connection({ source: tagNodeId("ta") }))).toBe(false);
    expect(isConnectable(connection({ source: tagNodeId("ta"), target: tagNodeId("tb") }))).toBe(
      false,
    );
  });

  it("refuses a tag dropped on a board — neither table would take the row", () => {
    expect(isConnectable(connection({ source: boardNodeId(BOARD), target: tagNodeId("ta") }))).toBe(
      false,
    );
  });

  it("refuses a connection with no endpoint", () => {
    expect(isConnectable(connection({ target: null as unknown as string }))).toBe(false);
    expect(isConnectable(connection({ source: "" }))).toBe(false);
  });
});

describe("isConnectable — boards", () => {
  it("accepts board → project", () => {
    expect(isConnectable(connection({ source: boardNodeId(BOARD), target: "p1" }))).toBe(true);
  });

  it("accepts project → board: the wire says the same thing either way round", () => {
    expect(isConnectable(connection({ source: "p1", target: boardNodeId(BOARD) }))).toBe(true);
  });

  it("refuses board ↔ board — a board groups projects, not boards", () => {
    expect(
      isConnectable(connection({ source: boardNodeId(BOARD), target: boardNodeId(OTHER_BOARD) })),
    ).toBe(false);
  });

  it("refuses a board wired to itself", () => {
    const id = boardNodeId(BOARD);
    expect(isConnectable(connection({ source: id, target: id }))).toBe(false);
  });

  // A duplicate is answered with a notice at drop time, not by a silent refusal mid-drag.
  it("still allows a pair that is already a membership, so the user gets told why", () => {
    expect(isConnectable(connection({ source: boardNodeId(BOARD), target: "p1" }))).toBe(true);
  });
});

describe("boardConnection", () => {
  it("normalises both directions to { boardId, projectId }", () => {
    const expected = { boardId: BOARD, projectId: "p1" };
    expect(boardConnection(connection({ source: boardNodeId(BOARD), target: "p1" }))).toEqual(
      expected,
    );
    expect(boardConnection(connection({ source: "p1", target: boardNodeId(BOARD) }))).toEqual(
      expected,
    );
  });

  it("answers null for anything that is not exactly one board end", () => {
    expect(boardConnection(connection())).toBeNull();
    expect(
      boardConnection(connection({ source: boardNodeId(BOARD), target: boardNodeId(OTHER_BOARD) })),
    ).toBeNull();
    expect(
      boardConnection(connection({ source: tagNodeId("ta"), target: boardNodeId(BOARD) })),
    ).toBeNull();
    expect(boardConnection(connection({ source: "", target: boardNodeId(BOARD) }))).toBeNull();
  });
});

describe("connectNodes — project edges", () => {
  it("never calls the action for a wire dropped on a tag", async () => {
    const d = deps();
    await connectNodes(connection({ target: tagNodeId("ta") }), d);

    expect(d.createEdge).not.toHaveBeenCalled();
    expect(d.addProjectToBoard).not.toHaveBeenCalled();
    expect(d.onError).not.toHaveBeenCalled();
  });

  it("creates the edge and clears any error on screen", async () => {
    const d = deps();
    await connectNodes(connection(), d);

    // No `kind`: the column default (`relates_to`) applies and the user re-types the edge.
    expect(d.createEdge).toHaveBeenCalledExactlyOnceWith("a", "b");
    expect(d.onSuccess).toHaveBeenCalledOnce();
    expect(d.onError).not.toHaveBeenCalled();
  });

  it("reports the action's message instead of swallowing it", async () => {
    const d = deps({ edge: { ok: false, error: { code: "internal_error", message: "Dup." } } });

    await connectNodes(connection(), d);

    expect(d.onError).toHaveBeenCalledExactlyOnceWith("Dup.");
    expect(d.onSuccess).not.toHaveBeenCalled();
  });

  it("never calls the action for a self-edge", async () => {
    const d = deps();
    await connectNodes(connection({ source: "a", target: "a" }), d);

    expect(d.createEdge).not.toHaveBeenCalled();
    expect(d.onError).not.toHaveBeenCalled();
  });
});

describe("connectNodes — board memberships", () => {
  it("adds the project to the board, whichever end the drag started at", async () => {
    const d = deps();
    await connectNodes(connection({ source: "p1", target: boardNodeId(BOARD) }), d);

    expect(d.addProjectToBoard).toHaveBeenCalledExactlyOnceWith(BOARD, "p1");
    expect(d.createEdge).not.toHaveBeenCalled();
    expect(d.onSuccess).toHaveBeenCalledOnce();
  });

  it("draws the optimistic edge before the write and keeps it when the write lands", async () => {
    const d = deps();
    await connectNodes(connection({ source: boardNodeId(BOARD), target: "p1" }), d);

    expect(d.onBoardLinkOptimistic).toHaveBeenCalledExactlyOnceWith({
      boardId: BOARD,
      projectId: "p1",
    });
    expect(d.rollback).not.toHaveBeenCalled();
  });

  it("rolls the optimistic edge back and reports when the write is refused", async () => {
    const d = deps({
      link: { ok: false, error: { code: "unauthorized", message: "Sessão necessária." } },
    });

    await connectNodes(connection({ source: boardNodeId(BOARD), target: "p1" }), d);

    expect(d.rollback).toHaveBeenCalledOnce();
    expect(d.onError).toHaveBeenCalledExactlyOnceWith("Sessão necessária.");
    expect(d.onSuccess).not.toHaveBeenCalled();
  });

  it("says so and writes nothing when the project is already a member", async () => {
    const d = deps({ member: true });

    await connectNodes(connection({ source: boardNodeId(BOARD), target: "p1" }), d);

    expect(d.onNotice).toHaveBeenCalledExactlyOnceWith(ALREADY_MEMBER_MESSAGE);
    expect(d.addProjectToBoard).not.toHaveBeenCalled();
    expect(d.onBoardLinkOptimistic).not.toHaveBeenCalled();
    expect(d.onError).not.toHaveBeenCalled();
  });

  it("never writes a membership for a board dropped on another board", async () => {
    const d = deps();
    await connectNodes(
      connection({ source: boardNodeId(BOARD), target: boardNodeId(OTHER_BOARD) }),
      d,
    );

    expect(d.addProjectToBoard).not.toHaveBeenCalled();
    expect(d.createEdge).not.toHaveBeenCalled();
  });
});

describe("splitEdgeCut", () => {
  it("routes each deleted edge by the shape of its id", () => {
    const cut = splitEdgeCut(["edge-uuid", boardEdgeId(BOARD, "p1"), "tagedge:t1:p1"]);

    expect(cut.projectEdgeIds).toEqual(["edge-uuid"]);
    expect(cut.boardLinks).toEqual([
      { boardId: BOARD, projectId: "p1", edgeId: boardEdgeId(BOARD, "p1") },
    ]);
  });

  it("drops a tag edge entirely — deleting one would be a no-op DELETE by a made-up id", () => {
    expect(splitEdgeCut(["tagedge:t1:p1"])).toEqual({ projectEdgeIds: [], boardLinks: [] });
  });

  it("answers two empty lists for an empty cut", () => {
    expect(splitEdgeCut([])).toEqual({ projectEdgeIds: [], boardLinks: [] });
  });
});

/* -------------------------------------------------------------------------- */
/* A region is never an endpoint                                      */
/* -------------------------------------------------------------------------- */

const REGION = "r1";

describe("isConnectable — regions", () => {
  it("refuses a region at either end, and two regions", () => {
    expect(isConnectable(connection({ source: regionNodeId(REGION) }))).toBe(false);
    expect(isConnectable(connection({ target: regionNodeId(REGION) }))).toBe(false);
    expect(
      isConnectable(connection({ source: regionNodeId(REGION), target: regionNodeId("r2") })),
    ).toBe(false);
  });

  it("refuses a region even opposite a board, which is otherwise a valid half", () => {
    expect(
      isConnectable(connection({ source: boardNodeId(BOARD), target: regionNodeId(REGION) })),
    ).toBe(false);
  });

  it("boardConnection never reads a region as the project half", () => {
    expect(
      boardConnection(connection({ source: boardNodeId(BOARD), target: regionNodeId(REGION) })),
    ).toBeNull();
  });

  it("connectNodes writes nothing when a region is involved", async () => {
    const d = deps();
    await connectNodes(connection({ target: regionNodeId(REGION) }), d);

    expect(d.createEdge).not.toHaveBeenCalled();
    expect(d.addProjectToBoard).not.toHaveBeenCalled();
    expect(d.onError).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/* The drop lands on the node under the pointer, not on its neighbour  */
/* -------------------------------------------------------------------------- */

describe("CONNECTION_RADIUS", () => {
  it("is half the diagonal of a cloud at its base size, to the nearest ten", () => {
    // 160 * √2 / 2 = 113.1…
    expect(CONNECTION_RADIUS).toBe(110);
  });

  it("reaches the centre handle from anywhere on the smallest cloud or board card", () => {
    // The `drop` handle's centre *is* the node's centre, so what has to be inside the radius is
    // the distance from the centre to the far side of the node.
    expect(CONNECTION_RADIUS).toBeGreaterThanOrEqual(CLOUD_BASE_SIZE / 2);
    expect(CONNECTION_RADIUS).toBeGreaterThanOrEqual(BOARD_NODE_HEIGHT / 2);
  });

  it("stops short of a neighbour: smaller than a max-size cloud's own radius", () => {
    // The regression: at 160 — exactly `CLOUD_MAX_SIZE / 2` — a drop on cloud A was regularly
    // within reach of cloud B's handle centre, and the closest handle won.
    expect(CONNECTION_RADIUS).toBeLessThan(CLOUD_MAX_SIZE / 2);
    expect(CONNECTION_RADIUS).toBeLessThan(CLOUD_BASE_SIZE);
  });
});

describe("normaliseConnection", () => {
  it("turns the full-size drop handle back into the fixed out → in pair", () => {
    expect(normaliseConnection(connection({ targetHandle: NODE_DROP_HANDLE }))).toEqual({
      source: "a",
      target: "b",
      sourceHandle: CLOUD_SOURCE_HANDLE,
      targetHandle: CLOUD_TARGET_HANDLE,
    });
  });

  it("normalises a drag pulled out of a target handle, where the drop end is the source", () => {
    expect(
      normaliseConnection(
        connection({ sourceHandle: NODE_DROP_HANDLE, targetHandle: CLOUD_TARGET_HANDLE }),
      ),
    ).toEqual({
      source: "a",
      target: "b",
      sourceHandle: CLOUD_SOURCE_HANDLE,
      targetHandle: CLOUD_TARGET_HANDLE,
    });
  });

  it("never touches the node ids — they are the whole of the connection", () => {
    const normalised = normaliseConnection(
      connection({ source: boardNodeId(BOARD), target: "p1", targetHandle: NODE_DROP_HANDLE }),
    );
    expect(normalised.source).toBe(boardNodeId(BOARD));
    expect(normalised.target).toBe("p1");
  });
});

describe("connectNodes — a drop on the drop handle", () => {
  it("creates the project edge exactly as a drop on the rim dot would", async () => {
    const d = deps();
    await connectNodes(connection({ targetHandle: NODE_DROP_HANDLE }), d);

    expect(d.createEdge).toHaveBeenCalledExactlyOnceWith("a", "b");
  });

  it("adds the membership when the wire is released on a board card's drop box", async () => {
    const d = deps();
    await connectNodes(
      connection({ source: "p1", target: boardNodeId(BOARD), targetHandle: NODE_DROP_HANDLE }),
      d,
    );

    expect(d.addProjectToBoard).toHaveBeenCalledExactlyOnceWith(BOARD, "p1");
  });

  it("still refuses a self-drop: the node's own drop box is a valid end handle in loose mode", async () => {
    const d = deps();
    await connectNodes(connection({ source: "a", target: "a", targetHandle: NODE_DROP_HANDLE }), d);

    expect(d.createEdge).not.toHaveBeenCalled();
    expect(d.onError).not.toHaveBeenCalled();
  });

  it("still refuses a tag, a region and board ↔ board through the drop box", async () => {
    expect(
      isConnectable(connection({ target: tagNodeId("ta"), targetHandle: NODE_DROP_HANDLE })),
    ).toBe(false);
    expect(
      isConnectable(connection({ target: regionNodeId("r1"), targetHandle: NODE_DROP_HANDLE })),
    ).toBe(false);
    expect(
      isConnectable(
        connection({
          source: boardNodeId(BOARD),
          target: boardNodeId(OTHER_BOARD),
          targetHandle: NODE_DROP_HANDLE,
        }),
      ),
    ).toBe(false);
  });
});
