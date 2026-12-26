/**
 * What happens when the user finishes dragging a wire on the canvas.
 *
 * Extracted from `CanvasView` for one reason: React Flow's `onConnect` cannot be exercised
 * without a laid-out, measured flow in a real browser, and the interesting part of it is not
 * the drag — it is "which connections are refused, what gets written, and what the user is told
 * when the write fails". That part is pure and lives here.
 *
 * Two gestures share one drop:
 *
 * - **project ↔ project** creates a `project_edges` row. `kind` is deliberately not chosen at
 *   drop time: docs/03 §3 paints three edge kinds and the gesture carries no information about
 *   which one is meant, so the edge is created with the column default (`relates_to`) and
 *   re-typed afterwards from the edge itself.
 * - **board ↔ project** adds the project to the board — a `board_projects` row. The
 *   drag may start at either end, so the pair is normalised to `{ boardId, projectId }` before
 *   anything is written and neither the action nor the caller has to care which way it was drawn.
 */
import { tr } from "@/i18n/canvas";
import type { Connection, Edge } from "@xyflow/react";
import type { ActionResult, CreateEdgeResult } from "@/actions/projects";
import { CLOUD_BASE_SIZE } from "./cloud-style";
import {
  BOARD_NODE_HEIGHT,
  CLOUD_SOURCE_HANDLE,
  CLOUD_TARGET_HANDLE,
  boardIdFromNodeId,
  isBoardNodeId,
  isRegionNodeId,
  isTagEdgeId,
  isTagNodeId,
  parseBoardEdgeId,
} from "./graph-to-flow";

/* -------------------------------------------------------------------------- */
/* Where a drop lands                                                          */
/* -------------------------------------------------------------------------- */

/**
 * How close (in *flow* units, not pixels) a drop has to land to a handle **centre**
 * before React Flow will resolve it to that handle.
 *
 * This number only decides what happens when the pointer is released over *nothing*: a release
 * over a node is resolved by the full-size `drop` handle under the pointer (`NODE_DROP_HANDLE`),
 * which React Flow prefers over any distance. What the radius must therefore be is:
 *
 * - **big enough** that the centre handle of the node being dropped on is inside it even when
 *   the drop is off to one side — half the diagonal of a cloud at its base size,
 *   `160 * √2 / 2 ≈ 113`, rounded to 110, which also clears half a board card's short side
 *   (`BOARD_NODE_HEIGHT / 2 = 70`);
 * - **small enough** that a *neighbour's* centre is out of reach from outside that neighbour.
 *   The old 160 was exactly a max-size cloud's own radius, so at a zoomed-out fit view a drop
 *   on cloud A regularly resolved to cloud B's handle — the bug this replaces.
 */
export const CONNECTION_RADIUS = Math.max(
  Math.round(Math.hypot(CLOUD_BASE_SIZE, CLOUD_BASE_SIZE) / 2 / 10) * 10,
  BOARD_NODE_HEIGHT / 2,
);

/**
 * Forget which handle the pointer happened to land on.
 *
 * A drop can arrive on any of three ids — `in`, `out`, or the full-size `drop` box — and in
 * loose mode the drag may have been pulled *out of* a target handle, which makes the node the
 * wire was released on the connection's `source`. None of that carries meaning: a connection is
 * a pair of node ids, and the edge it creates is re-derived from the row with the fixed
 * `out → in` handles (`graph-to-flow.ts`). Normalising here keeps the rest of the module, and
 * anything that echoes the connection optimistically, from ever reading a `drop` handle back.
 */
export function normaliseConnection(connection: Connection): Connection {
  return {
    ...connection,
    sourceHandle: CLOUD_SOURCE_HANDLE,
    targetHandle: CLOUD_TARGET_HANDLE,
  };
}

/** A drop normalised into the pair `board_projects` actually stores. */
export type BoardConnection = { readonly boardId: string; readonly projectId: string };

/**
 * Said when the wire lands on a project the board already groups. Not an error — the user asked
 * for a state the graph is already in — so it is reported through `onNotice`, not `onError`.
 */
export const ALREADY_MEMBER_MESSAGE = tr("This project is already on the board.");

export type ConnectDeps = {
  /** `createEdge` from `@/actions/projects`; injected so a test never hits a Server Action. */
  readonly createEdge: (source: string, target: string) => Promise<CreateEdgeResult>;
  /** `addProjectToBoard` from `@/actions/boards`, injected for the same reason. */
  readonly addProjectToBoard: (boardId: string, projectId: string) => Promise<ActionResult>;
  /** Does the snapshot already hold this membership? Answered by the caller, which owns it. */
  readonly isBoardMember: (boardId: string, projectId: string) => boolean;
  /** Shown to the user (docs/03 §5: failures are Terracotta). */
  readonly onError: (message: string) => void;
  /** The quieter channel: "nothing to do", not "something broke". */
  readonly onNotice?: (message: string) => void;
  /** Clears whatever error was on screen. */
  readonly onSuccess?: () => void;
  /**
   * Draw the membership edge *now* and hand back the undo. The reducer confirms it moments later
   * from the `board_projects` INSERT; if the write is refused the returned function takes the
   * optimistic edge away again.
   */
  readonly onBoardLinkOptimistic?: (link: BoardConnection) => () => void;
};

/**
 * The `{ boardId, projectId }` this drop means, or `null` when it is not a board↔project drag.
 *
 * Exactly one end must be a board: board↔board is meaningless (a board groups projects, not
 * boards) and board↔tag is a foreign key that does not exist. Either *direction* is accepted —
 * the user may pull the wire out of the card or into it, and both say the same thing.
 */
export function boardConnection(connection: Connection | Edge): BoardConnection | null {
  const { source, target } = connection;
  if (!source || !target) return null;
  if (isTagNodeId(source) || isTagNodeId(target)) return null;
  // A region is scenery: it links to nothing, so it is never half of a membership.
  if (isRegionNodeId(source) || isRegionNodeId(target)) return null;

  const sourceBoard = boardIdFromNodeId(source);
  const targetBoard = boardIdFromNodeId(target);
  // Both ends a board, or neither: not this gesture.
  if ((sourceBoard === null) === (targetBoard === null)) return null;

  return sourceBoard === null
    ? { boardId: targetBoard as string, projectId: source }
    : { boardId: sourceBoard, projectId: target };
}

/**
 * A connection React Flow is willing to report but the graph cannot accept.
 *
 * `connectionMode="loose"` lets a drag end on *either* handle of a node (that is the whole
 * point — any side of a cloud is a drop target), and that includes the two handles of the node
 * the drag started from, so the self-edge check has to happen here as well as in
 * `project_edges_no_self_loop`.
 *
 * A tag node (`tag:<uuid>`, `graph-to-flow.ts`) is never a valid
 * endpoint. `project_edges` links two *projects*, and a tag↔project link is a `project_tags`
 * row written from the picker — a wire dropped on a tag pill has no edge to create, and the
 * insert would fail the foreign key anyway. A tag floating near a cloud is well within
 * `CONNECTION_RADIUS` of a drop: this check is what stops it.
 *
 * Board↔project is *admitted*, which is how a project joins a group, and
 * board↔board is refused. A duplicate is deliberately **not** refused here: `isValidConnection` runs while
 * the wire is still being dragged, and a silent refusal would leave the user with no idea why
 * the gesture did nothing. It is answered in `connectNodes` with a notice instead.
 *
 * A region (`region:<uuid>`) is refused at either end, for the same reason as a tag: a
 * region is a *painted rectangle*, it references nothing, and there is no row a wire dropped on
 * one could create. It matters more here than it does for a tag, because a region is large and
 * sits under the clouds — without this, a wire released anywhere inside one would be a silent
 * foreign-key failure. (React Flow never offers a region as a target anyway: `toRegionNodes`
 * marks it `connectable: false` and it renders no handle. This is the belt to that braces.)
 */
export function isConnectable(connection: Connection | Edge): boolean {
  const { source, target } = connection;
  // Falsy rather than `!== null`: React Flow types both as `string`, but an in-flight
  // connection really can arrive with a missing endpoint.
  if (!source || !target) return false;
  if (source === target) return false;
  if (isTagNodeId(source) || isTagNodeId(target)) return false;
  if (isRegionNodeId(source) || isRegionNodeId(target)) return false;
  if (boardConnection(connection) !== null) return true;
  // Past that point a board endpoint can only be the board↔board case.
  return !isBoardNodeId(source) && !isBoardNodeId(target);
}

/**
 * Persist one dropped connection, whichever of the two gestures it was.
 *
 * Never throws: a failure is reported, not raised.
 */
export async function connectNodes(input: Connection, deps: ConnectDeps): Promise<void> {
  // The handle the pointer landed on says nothing; the pair of node ids says it all.
  const connection = normaliseConnection(input);
  if (!isConnectable(connection)) return;

  const link = boardConnection(connection);

  if (link === null) {
    const result = await deps.createEdge(connection.source, connection.target);
    if (result.ok) deps.onSuccess?.();
    else deps.onError(result.error.message);
    return;
  }

  if (deps.isBoardMember(link.boardId, link.projectId)) {
    deps.onNotice?.(ALREADY_MEMBER_MESSAGE);
    return;
  }

  const rollback = deps.onBoardLinkOptimistic?.(link);
  const result = await deps.addProjectToBoard(link.boardId, link.projectId);

  if (result.ok) {
    deps.onSuccess?.();
    return;
  }

  rollback?.();
  deps.onError(result.error.message);
}

/* -------------------------------------------------------------------------- */
/* Cutting a wire                                                              */
/* -------------------------------------------------------------------------- */

/** The two kinds of cut a Delete keypress can mean, told apart by the edge id alone. */
export type EdgeCut = {
  /** `project_edges.id` — rows `deleteEdge` removes. */
  readonly projectEdgeIds: readonly string[];
  /** `board-edge:<boardId>:<projectId>` — memberships `removeProjectFromBoard` removes. */
  readonly boardLinks: readonly (BoardConnection & { readonly edgeId: string })[];
};

/**
 * Split the edges React Flow reports as deleted by what deleting them actually means.
 *
 * The id carries the kind: a `project_edges` row is a bare uuid, a membership is
 * `board-edge:<boardId>:<projectId>` (`graph-to-flow.ts`), and a tag edge is `tagedge:…` and is
 * dropped on the floor — tag links are `deletable: false`, so one can only arrive here through a
 * programmatic delete, and a `project_edges` DELETE by that id would be a silent no-op at best.
 */
export function splitEdgeCut(edgeIds: readonly string[]): EdgeCut {
  const projectEdgeIds: string[] = [];
  const boardLinks: (BoardConnection & { edgeId: string })[] = [];

  for (const edgeId of edgeIds) {
    if (isTagEdgeId(edgeId)) continue;
    const link = parseBoardEdgeId(edgeId);
    if (link !== null) boardLinks.push({ ...link, edgeId });
    else projectEdgeIds.push(edgeId);
  }

  return { projectEdgeIds, boardLinks };
}
