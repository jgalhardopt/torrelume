"use client";

/**
 * The canvas (`docs/03-DESIGN-SYSTEM.md` §3).
 *
 * The page hands down one server-rendered `GraphSnapshot`; `useLiveGraph` keeps it current
 * over Realtime, and everything on screen is derived from it. React Flow owns exactly two
 * pieces of state we cannot derive — the live node array (selection, measured size, the
 * position mid-drag) and the viewport — and both are reconciled here:
 *
 * - `pending` holds positions dragged but not yet confirmed by the server, so a cloud never
 *   snaps back between `onNodeDragStop` and the `revalidatePath` round trip;
 * - `removedEdgeIds` does the same for a deleted edge;
 * - `mergeNodes` folds each new snapshot into the live array without dropping selection.
 *
 * Nothing in the render path allocates a fresh style/handler object per frame: the node type
 * map and the minimap accessors are module constants, the handlers are `useCallback`, and
 * `CloudNode` is memoised — which is what keeps a 30-node / 300-task graph at 60 fps.
 */
import { tr } from "@/i18n/canvas";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { homeUrl, replaceUrl } from "@/lib/url/replace-url";
import {
  Background,
  BackgroundVariant,
  ControlButton,
  Controls,
  MiniMap,
  ConnectionMode,
  ReactFlow,
  ReactFlowProvider,
  applyNodeChanges,
  useNodesInitialized,
  useReactFlow,
  useStore,
  useStoreApi,
  type Connection,
  type Edge,
  type EdgeChange,
  type InternalNode,
  type NodeChange,
  type NodeProps,
  type NodeTypes,
  type ReactFlowState,
  type Viewport,
} from "@xyflow/react";
import {
  addProjectToBoard,
  removeProjectFromBoard,
  updateBoardLink,
  updateBoardNodeStyle,
  updateBoardPosition,
} from "@/actions/boards";
import {
  createEdge,
  deleteEdge,
  updateEdge,
  updateProjectNodeStyle,
  updateProjectPosition,
} from "@/actions/projects";
import { createRegion, deleteRegion, updateRegion, updateRegionBounds } from "@/actions/regions";
import { updateTagPosition } from "@/actions/tags";
import { BoardDialog } from "@/components/boards/BoardDialog";
import { RegionDialog } from "@/components/regions/RegionDialog";
import { hasOpenOverlay, isShortcutBlocked } from "@/components/overlay-stack";
import { setViewportCenter } from "@/components/projects/viewport-center";
import { TAG_SWATCH, tagColour } from "@/components/tags/tag-colour";
import type { GraphSnapshot, RegionRow } from "@/lib/data/types";
import "./canvas.css";
import { CanvasClockContext, useCanvasClockSource } from "./clock";
import { CloudNode } from "./CloudNode";
import { cloudStyle } from "./cloud-style";
import { CONNECTION_RADIUS, connectNodes, isConnectable, splitEdgeCut } from "./connect";
import { BoardNode } from "./BoardNode";
import { EdgeEditContext, EDGE_TYPES } from "./EditableEdge";
import { EdgeEditor, type EdgeEditPatch, type EdgeEditorTarget } from "./EdgeEditor";
import { readEdgeStyle } from "./edge-style";
import type { BoardNodeType, RegionNodeType } from "./graph-to-flow";
import { keydownCameFromNodeControl } from "./keyboard";
import {
  boardEdgeId,
  boardIdFromNodeId,
  isTagEdgeId,
  mergeNodes,
  parseBoardEdgeId,
  pruneBoardPending,
  pruneBoardSizePending,
  pruneEdgeOverrides,
  prunePending,
  pruneRegionOverrides,
  pruneRegionPending,
  pruneSizePending,
  pruneTagPending,
  regionIdFromNodeId,
  tagIdFromNodeId,
  toBoardEdges,
  toBoardNodes,
  nameEdges,
  boardNodeId,
  tagNodeId,
  toFlowEdges,
  toFlowNodes,
  toRegionNodes,
  toTagEdges,
  toTagNodes,
  type CanvasNodeType,
  type CloudNodeType,
  type EdgeOverride,
  type EdgeOverrides,
  type NodeSize,
  type PendingBounds,
  type PendingNodeSizes,
  type PendingPositions,
  type PendingSizes,
  type RegionBounds,
  type RegionOverride,
  type RegionOverrides,
} from "./graph-to-flow";
import { RegionNode } from "./RegionNode";
import { TagNode } from "./TagNode";
import { canvasInteraction } from "./canvas-mode";
import { debounce, readViewport, writeViewport } from "./viewport-storage";
import {
  FIT_ALL_MIN_ZOOM,
  minReadableZoom,
  offscreenNotice,
  openingCandidates,
  readableFitViewport,
  sameViewport,
  viewportShowsNodes,
  type FocusCandidate,
  type Rect,
} from "./readable-zoom";
import { useViewer } from "@/components/people/viewer-context";
import { accessTo } from "@/lib/people/viewer";
import { EmptyCanvas } from "./EmptyCanvas";
import { usePhone } from "@/hooks/usePhone";
import type { FirstStepsDone } from "@/lib/sala/first-steps";
import { COLOR, withAlpha } from "@/lib/theme/tokens";
import { safeAction } from "@/lib/safe-action";

/* Module constants: passing a fresh object here would remount every node on every render. */
const TAG_TYPES = { tag: TagNode } as const;

/**
 * A tag, a board and a region have no urgency ramp, so the minimap paints them in their brand
 * colour (a region is the *backdrop* of the map for the same reason it is on the canvas).
 */
const nodeSwatch = (node: CanvasNodeType): string =>
  node.type === "tag" || node.type === "board" || node.type === "region"
    ? TAG_SWATCH[tagColour(node.data.colour)]
    : cloudStyle(node.data.stats).swatch;

const MINIMAP_NODE_COLOUR = nodeSwatch;
const MINIMAP_STROKE = nodeSwatch;

/**
 * The flow-space boxes the opening view may look at, from React Flow's *measured*
 * nodes (absolute position, measured size). A region is a backdrop, not a destination; a project
 * waiting on the owner weighs 4, anything else 1.
 */
function focusCandidates(internals: Iterable<InternalNode<CanvasNodeType>>): FocusCandidate[] {
  const boxes: FocusCandidate[] = [];
  for (const internal of internals) {
    // The user node narrows on `type`; the internal one carries the measured box.
    const node = internal.internals.userNode;
    if (node.type === "region" || internal.hidden === true) continue;
    const w = internal.measured.width ?? internal.width ?? 0;
    const h = internal.measured.height ?? internal.height ?? 0;
    if (w <= 0 || h <= 0) continue;
    const weight = node.type === "cloud" && node.data.stats.hitl_count > 0 ? 4 : 1;
    const { x, y } = internal.internals.positionAbsolute;
    boxes.push({ x, y, w, h, weight });
  }
  return boxes;
}

/** The flow-space boxes of the project clouds alone (measured), for "Ver tudo". */
function projectBoxes(internals: Iterable<InternalNode<CanvasNodeType>>): Rect[] {
  const boxes: Rect[] = [];
  for (const internal of internals) {
    if (internal.internals.userNode.type !== "cloud" || internal.hidden === true) continue;
    const w = internal.measured.width ?? internal.width ?? 0;
    const h = internal.measured.height ?? internal.height ?? 0;
    if (w <= 0 || h <= 0) continue;
    const { x, y } = internal.internals.positionAbsolute;
    boxes.push({ x, y, w, h });
  }
  return boxes;
}

/** Store selectors for the opening view: module constants, so `useStore` never re-subscribes. */
const selectPaneWidth = (state: ReactFlowState): number => state.width;
const selectPaneHeight = (state: ReactFlowState): number => state.height;
const selectPanZoomReady = (state: ReactFlowState): boolean => state.panZoom !== null;

const MOVED: Readonly<Record<string, string>> = {
  up: tr("Moved up."),
  down: tr("Moved down."),
  left: tr("Moved left."),
  right: tr("Moved right."),
};
/** Every text React Flow gives a screen reader (its own are in English and read out coordinates). */
const ARIA_LABEL_CONFIG = {
  "node.a11yDescription.default": tr("Press Enter or Space to select."),
  "node.a11yDescription.keyboardDisabled": tr(
    "Press Enter or Space to select. The arrow keys then move it.",
  ),
  "node.a11yDescription.ariaLiveMessage": ({ direction }: { direction: string }) =>
    MOVED[direction] ?? tr("Moved."),
  "edge.a11yDescription.default": tr("Press Enter or Space to select."),
  "controls.ariaLabel": tr("Canvas controls"),
  "minimap.ariaLabel": tr("Canvas map"),
  "handle.ariaLabel": tr("Connection point"),
  "controls.zoomIn.ariaLabel": tr("Zoom in"),
  "controls.zoomOut.ariaLabel": tr("Zoom out"),
  "controls.fitView.ariaLabel": tr("View all"),
} as const;
/** The four-corners mark React Flow draws on its own fit button (same path, same box). */
function FitAllIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 30" aria-hidden="true">
      <path d="M3.692 4.63c0-.53.4-.938.939-.938h5.215V0H4.708C2.13 0 0 2.054 0 4.63v5.216h3.692V4.631zM27.354 0h-5.2v3.692h5.17c.53 0 .984.4.984.939v5.215H32V4.631A4.624 4.624 0 0027.354 0zm.954 24.83c0 .532-.4.94-.939.94h-5.215v3.768h5.215c2.577 0 4.631-2.13 4.631-4.707v-5.139h-3.692v5.139zm-23.677.94c-.531 0-.939-.4-.939-.94v-5.138H0v5.139c0 2.577 2.13 4.707 4.708 4.707h5.138V25.77H4.631z" />
    </svg>
  );
}

/** The key that fits the whole graph: free of every other shortcut, no modifier. */
const FIT_ALL_KEY = "0";
const DEFAULT_EDGE_OPTIONS = { type: "default" } as const;
/** The default wire: a project dependency, Teal (docs/03 §3). */
/** The minimap paints into SVG attributes, where `var(--color-*)` does not resolve. */
const MINIMAP_MASK = withAlpha(COLOR.bg, 0.62);
const MINIMAP_BG = withAlpha(COLOR.bgElev, 0.72);
const CONNECTION_LINE_STYLE = { stroke: COLOR.teal, strokeWidth: 2 } as const;
/** Dragged out of a board card, the wire is a membership: the board's colour and the same dash
    `toBoardEdges` paints, so the line the user is dragging looks like the edge it will become. */
const BOARD_CONNECTION_DASH = "4 8";
const PRO_OPTIONS = { hideAttribution: false };
const PROJECT_PARAM = "project";
/** The tag highlight lives in the URL so the master list shares the same filter. */
const TAG_PARAM = "tag";
/** The board group focus, the same shape and the same sharing as `?tag`. */
const BOARD_PARAM = "board";
/**
 * Which region's panel is open. In the URL rather than in state because "Nova região"
 * lives in the top bar (`NewRegionButton`), outside this component: it draws the box and then
 * names the region it wants edited, exactly as `NewProjectButton` names the project it wants
 * opened through `?project=`.
 */
const REGION_PARAM = "region";

/** Long enough to read, short enough not to become furniture (docs/03 §7). */
const ERROR_VISIBLE_MS = 6000;

/** Debounce windows: coalesce a burst of drags / a pan into one write. */
const POSITION_SAVE_MS = 350;
const VIEWPORT_SAVE_MS = 250;
/** A resize fires a change per frame, so its own (tighter) window. */
const REGION_SAVE_MS = 300;
/** The same window for a cloud/board corner drag, for the same reason. */
const NODE_SIZE_SAVE_MS = 300;

const EMPTY_PENDING: PendingPositions = new Map();
const EMPTY_IDS: ReadonlySet<string> = new Set<string>();
/** No line is being previewed. */
const EMPTY_OVERRIDES: EdgeOverrides = new Map();
/** No region is being dragged/resized, and none is being previewed. */
const EMPTY_BOUNDS: PendingBounds = new Map();
const EMPTY_REGION_OVERRIDES: RegionOverrides = new Map();
/** No cloud and no board card is being resized. */
const EMPTY_SIZES: PendingSizes = new Map();
const EMPTY_NODE_SIZES: PendingNodeSizes = new Map();

/** Keep only the ids `keep` still accepts; the same set comes back when nothing changed. */
function filterIds(ids: ReadonlySet<string>, keep: (id: string) => boolean): ReadonlySet<string> {
  if (ids.size === 0) return ids;
  const next = new Set<string>();
  for (const id of ids) if (keep(id)) next.add(id);
  return next.size === ids.size ? ids : next;
}

/** Drop optimistically-removed edge ids the server has actually deleted. */
function retainExisting(
  ids: ReadonlySet<string>,
  rows: readonly { readonly id: string }[],
): ReadonlySet<string> {
  if (ids.size === 0) return ids;
  const live = new Set(rows.map((row) => row.id));
  const next = new Set<string>();
  for (const id of ids) if (live.has(id)) next.add(id);
  return next.size === ids.size ? ids : next;
}

export type CanvasViewProps = {
  /**
   * The live snapshot, owned by `Workspace` (`useLiveGraph` moved up so the canvas
   * and the master list share one Realtime channel and one copy of the graph).
   */
  readonly snapshot: GraphSnapshot;
  /** The slide-over opener; without it the selection lives in the URL. */
  readonly onSelectProject?: (projectId: string | null) => void;
  /** Surfaced as a toast; for now failures are reported here and reverted. */
  readonly onError?: (message: string) => void;
  /** What a new owner still has to do, for the empty canvas; `null` once they are past it. */
  readonly firstSteps?: FirstStepsDone | null;
};

function CanvasFlow({ snapshot, onSelectProject, onError, firstSteps = null }: CanvasViewProps) {
  const searchParams = useSearchParams();
  const phone = usePhone();
  // Under 40rem the canvas only reads: see `canvas-mode.ts`.
  const viewer = useViewer();
  const owner = viewer.role === "owner";
  const interaction = useMemo(() => canvasInteraction(phone, owner), [phone, owner]);
  const { editable, nodesDraggable, nodesConnectable, deleteKeyCode } = interaction;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { getNode, screenToFlowPosition, setViewport, getViewport } = useReactFlow<
    CanvasNodeType,
    Edge
  >();
  const flowStore = useStoreApi<CanvasNodeType, Edge>();
  const nodesMeasured = useNodesInitialized();
  const paneWidth = useStore(selectPaneWidth);
  const paneHeight = useStore(selectPaneHeight);
  const panZoomReady = useStore(selectPanZoomReady);

  const [pending, setPending] = useState<PendingPositions>(EMPTY_PENDING);
  /** Keyed by *tag* id (not node id): the tag counterpart of `pending`. */
  const [tagPending, setTagPending] = useState<PendingPositions>(EMPTY_PENDING);
  /** Keyed by *board* id (not node id): the board counterpart of `pending`. */
  const [boardPending, setBoardPending] = useState<PendingPositions>(EMPTY_PENDING);
  /** The board whose `BoardDialog` is open, or `null`. */
  const [editingBoardId, setEditingBoardId] = useState<string | null>(null);
  /**
   * Manual size overrides dragged on a corner but not yet confirmed, keyed by *project*
   * and *board* id. The size counterpart of `pending`/`boardPending`, and optimistic for exactly
   * the same reason: the node array is derived from the snapshot on every render, so without
   * these a resized node would snap back to its stored size between the drag and the round trip.
   */
  const [sizePending, setSizePending] = useState<PendingSizes>(EMPTY_SIZES);
  const [boardSizePending, setBoardSizePending] = useState<PendingNodeSizes>(EMPTY_NODE_SIZES);
  /**
   * The region state, four pieces and all optimistic for the same reason everything
   * else here is: the node array is derived from the snapshot on every render.
   *
   * `regionPending` is the geometry of a box being dragged or resized; `regionOverrides` is what
   * `RegionDialog` is previewing; `removedRegionIds` keeps a deleted box off screen while the
   * write is in flight; `undoneRegion` is the row behind the "Anular" chip.
   */
  const [regionPending, setRegionPending] = useState<PendingBounds>(EMPTY_BOUNDS);
  const [regionOverrides, setRegionOverrides] = useState<RegionOverrides>(EMPTY_REGION_OVERRIDES);
  const [removedRegionIds, setRemovedRegionIds] = useState<ReadonlySet<string>>(EMPTY_IDS);
  const [undoneRegion, setUndoneRegion] = useState<RegionRow | null>(null);
  const [selectedEdgeIds, setSelectedEdgeIds] = useState<ReadonlySet<string>>(EMPTY_IDS);
  const [removedEdgeIds, setRemovedEdgeIds] = useState<ReadonlySet<string>>(EMPTY_IDS);
  /**
   * The two optimistic halves of the membership gesture, both keyed by `boardEdgeId`:
   * links drawn but not yet confirmed by `board_projects`, and links cut but not yet gone from it.
   * React Flow's own removal is irrelevant here (the edge array is fully derived), so these sets
   * *are* the optimistic state, and dropping an id is what makes a failed write snap back.
   */
  const [pendingMemberIds, setPendingMemberIds] = useState<ReadonlySet<string>>(EMPTY_IDS);
  const [removedMemberIds, setRemovedMemberIds] = useState<ReadonlySet<string>>(EMPTY_IDS);
  // Cuts whose `removeProjectFromBoard` call is still in flight. A link that was only
  // optimistic (its realtime INSERT has not landed yet) is not in `memberEdgeIds`, so without
  // this the reconciliation below would forget the cut and the wire would stay on screen.
  const [cutInFlightIds, setCutInFlightIds] = useState<ReadonlySet<string>>(EMPTY_IDS);
  /** The colour of the wire currently being dragged, when it started on a board card. */
  const [connectColour, setConnectColour] = useState<string | null>(null);
  /**
   * The line whose `EdgeEditor` is open (a `project_edges` id or a `board-edge:` id),
   * and the unsaved edits being previewed on the canvas.
   *
   * The edge array is fully derived from the snapshot on every render, so a preview cannot live
   * in React Flow's edge state: `edgeOverrides` *is* the preview, exactly as `pending` is for a
   * dragged cloud, and it is retired by `pruneEdgeOverrides` when the Realtime `UPDATE` lands.
   */
  const [editingEdgeId, setEditingEdgeId] = useState<string | null>(null);
  const [edgeOverrides, setEdgeOverrides] = useState<EdgeOverrides>(EMPTY_OVERRIDES);

  // One shared minute tick for every deadline chip; `null` until mount, so SSR and
  // hydration agree on rendering no countdown at all.
  const now = useCanvasClockSource();

  /* ---------------------------------------------------------------- derive */

  // An override the server has caught up with is retired during render rather than in an
  // effect: an effect would render the stale position once before correcting it.
  const livePending = useMemo(
    () => prunePending(pending, snapshot.projects),
    [pending, snapshot.projects],
  );
  if (livePending !== pending) setPending(livePending);

  const liveTagPending = useMemo(
    () => pruneTagPending(tagPending, snapshot.tags),
    [tagPending, snapshot.tags],
  );
  if (liveTagPending !== tagPending) setTagPending(liveTagPending);

  const liveBoardPending = useMemo(
    () => pruneBoardPending(boardPending, snapshot.boards),
    [boardPending, snapshot.boards],
  );
  if (liveBoardPending !== boardPending) setBoardPending(liveBoardPending);

  const liveSizePending = useMemo(
    () => pruneSizePending(sizePending, snapshot.projects),
    [sizePending, snapshot.projects],
  );
  if (liveSizePending !== sizePending) setSizePending(liveSizePending);

  const liveBoardSizePending = useMemo(
    () => pruneBoardSizePending(boardSizePending, snapshot.boards),
    [boardSizePending, snapshot.boards],
  );
  if (liveBoardSizePending !== boardSizePending) setBoardSizePending(liveBoardSizePending);

  const liveRemoved = useMemo(
    () => retainExisting(removedEdgeIds, snapshot.edges),
    [removedEdgeIds, snapshot.edges],
  );
  if (liveRemoved !== removedEdgeIds) setRemovedEdgeIds(liveRemoved);

  const liveOverrides = useMemo(
    () => pruneEdgeOverrides(edgeOverrides, snapshot.edges, snapshot.boardProjects),
    [edgeOverrides, snapshot.edges, snapshot.boardProjects],
  );
  if (liveOverrides !== edgeOverrides) setEdgeOverrides(liveOverrides);

  const liveRegionPending = useMemo(
    () => pruneRegionPending(regionPending, snapshot.regions),
    [regionPending, snapshot.regions],
  );
  if (liveRegionPending !== regionPending) setRegionPending(liveRegionPending);

  const liveRegionOverrides = useMemo(
    () => pruneRegionOverrides(regionOverrides, snapshot.regions),
    [regionOverrides, snapshot.regions],
  );
  if (liveRegionOverrides !== regionOverrides) setRegionOverrides(liveRegionOverrides);

  const liveRemovedRegions = useMemo(
    () => retainExisting(removedRegionIds, snapshot.regions),
    [removedRegionIds, snapshot.regions],
  );
  if (liveRemovedRegions !== removedRegionIds) setRemovedRegionIds(liveRemovedRegions);

  // Every membership the snapshot currently holds, as edge ids — the single source both
  // optimistic sets are reconciled against, and the duplicate check `connect.ts` asks for.
  const memberEdgeIds = useMemo(
    () =>
      new Set(snapshot.boardProjects.map((link) => boardEdgeId(link.board_id, link.project_id))),
    [snapshot.boardProjects],
  );

  // A pending link the reducer has confirmed is no longer pending; a cut link the reducer has
  // taken away no longer needs hiding. Retired during render for the same reason `pending` is.
  const livePendingMembers = useMemo(
    () => filterIds(pendingMemberIds, (id) => !memberEdgeIds.has(id)),
    [pendingMemberIds, memberEdgeIds],
  );
  if (livePendingMembers !== pendingMemberIds) setPendingMemberIds(livePendingMembers);

  const liveRemovedMembers = useMemo(
    () => filterIds(removedMemberIds, (id) => memberEdgeIds.has(id) || cutInFlightIds.has(id)),
    [removedMemberIds, memberEdgeIds, cutInFlightIds],
  );
  if (liveRemovedMembers !== removedMemberIds) setRemovedMemberIds(liveRemovedMembers);

  /* ------------------------------------------------------------ tag filter */

  // `?tag=<slug>` is the whole filter state: shareable, survives a reload, and the master list
  // reads the very same param (`src/components/master-list/filters.ts`).
  const activeTagSlug = searchParams.get(TAG_PARAM);

  const activeTagId = useMemo(() => {
    if (activeTagSlug === null) return null;
    return snapshot.tags.find((tag) => tag.slug === activeTagSlug)?.id ?? null;
  }, [snapshot.tags, activeTagSlug]);

  // `?board=<slug>` is the group focus, and it is mutually exclusive with `?tag`: both
  // dim the same clouds, and two overlapping dims would leave nothing legible. Setting one
  // clears the other (`setTagParam` / `setBoardParam` below), and this reader prefers `board`
  // so a hand-edited URL carrying both still has one unambiguous focus.
  const activeBoardSlug = searchParams.get(BOARD_PARAM);

  const activeBoardId = useMemo(() => {
    if (activeBoardSlug === null) return null;
    return snapshot.boards.find((board) => board.slug === activeBoardSlug)?.id ?? null;
  }, [snapshot.boards, activeBoardSlug]);

  /**
   * The region whose panel is open, resolved against the snapshot: a `?region=` naming
   * a row that is not here (deleted in another tab, or the INSERT from "Nova região" still in
   * flight) simply shows no panel, and the panel appears by itself when the row lands.
   */
  const editingRegionId = useMemo(() => {
    const requested = searchParams.get(REGION_PARAM);
    if (requested === null) return null;
    const present = snapshot.regions.some((region) => region.id === requested);
    return present && !liveRemovedRegions.has(requested) ? requested : null;
  }, [searchParams, snapshot.regions, liveRemovedRegions]);

  // Reads the live URL when called instead of closing over `searchParams`: depending on
  // it made this callback (and through `handleEditRegion` the `nodeTypes` memo) new on every URL
  // change — opening a project, switching the view, each keystroke of the list search — so React
  // Flow unmounted and re-measured every node each time (a likely source of the logged
  // "ResizeObserver loop" errors). `replaceUrl` writes through the History API, so
  // `window.location` is always current.
  const setRegionParam = useCallback((regionId: string | null) => {
    const params = new URLSearchParams(window.location.search);
    if (regionId === null) params.delete(REGION_PARAM);
    else params.set(REGION_PARAM, regionId);
    const query = params.toString();
    replaceUrl(homeUrl(query));
  }, []);

  /**
   * Clouds the active tag / board does *not* cover; they dim to 0.35 while the focus is on.
   * One mechanism for both (`CANVAS_DIM_CLASS` in `canvas.css`), so the two never fight.
   */
  const dimmedIds = useMemo<ReadonlySet<string> | undefined>(() => {
    const linked =
      activeBoardId !== null
        ? new Set(
            snapshot.boardProjects
              .filter((link) => link.board_id === activeBoardId)
              .map((link) => link.project_id),
          )
        : activeTagId !== null
          ? new Set(
              snapshot.projectTags
                .filter((link) => link.tag_id === activeTagId)
                .map((link) => link.project_id),
            )
          : null;

    if (linked === null) return undefined;
    return new Set(snapshot.projects.map((project) => project.id).filter((id) => !linked.has(id)));
  }, [activeBoardId, activeTagId, snapshot.boardProjects, snapshot.projectTags, snapshot.projects]);

  const derivedNodes = useMemo<CanvasNodeType[]>(
    () => [
      // First in the array *and* pinned to a negative z-index: a region is the backdrop,
      // and the tag/board dim deliberately never reaches it (dimming the thing that says where a
      // group lives would defeat the focus it is part of).
      ...toRegionNodes(snapshot.regions, liveRegionPending, {
        overrides: liveRegionOverrides,
        removedIds: liveRemovedRegions,
      }),
      ...toFlowNodes(snapshot.projects, snapshot.stats, livePending, {
        dimmedIds,
        coverUrls: snapshot.coverUrls,
        pendingSizes: liveSizePending,
        workClosed: (projectId) => accessTo(viewer, projectId).work === "none",
      }),
      ...toTagNodes(snapshot.tags, snapshot.projectTags, snapshot.projects, liveTagPending, {
        activeSlug: activeTagSlug,
      }),
      ...toBoardNodes(
        snapshot.boards,
        snapshot.boardProjects,
        snapshot.projects,
        liveBoardPending,
        {
          activeSlug: activeBoardSlug,
          imageUrls: snapshot.boardImageUrls,
          // A tag filter dims every board too: the focus is that tag, not a group.
          dimmed: activeTagSlug !== null,
          pendingSizes: liveBoardSizePending,
        },
      ),
    ],
    [
      viewer,
      snapshot.projects,
      snapshot.stats,
      snapshot.coverUrls,
      snapshot.tags,
      snapshot.projectTags,
      snapshot.boards,
      snapshot.boardProjects,
      snapshot.boardImageUrls,
      snapshot.regions,
      livePending,
      liveTagPending,
      liveBoardPending,
      liveSizePending,
      liveBoardSizePending,
      liveRegionPending,
      liveRegionOverrides,
      liveRemovedRegions,
      dimmedIds,
      activeTagSlug,
      activeBoardSlug,
    ],
  );

  // React Flow owns `nodes` (selection, measured size, the position mid-drag), so a new
  // snapshot is *folded into* that array rather than replacing it. This is the "adjust
  // state when a prop changes" pattern: it re-renders before the DOM is touched, where an
  // effect would paint the previous graph first.
  const [nodes, setNodes] = useState<CanvasNodeType[]>(derivedNodes);
  const [renderedBase, setRenderedBase] = useState<CanvasNodeType[]>(derivedNodes);
  if (renderedBase !== derivedNodes) {
    setRenderedBase(derivedNodes);
    setNodes((current) => mergeNodes(current, derivedNodes));
  }

  /** What the edges join, by node id: read out instead of the ids. */
  const nodeNames = useMemo(
    () =>
      new Map<string, string>([
        ...snapshot.projects.map((project) => [project.id, project.name] as const),
        ...snapshot.tags.map((tag) => [tagNodeId(tag.id), tag.name] as const),
        ...snapshot.boards.map((board) => [boardNodeId(board.id), board.title] as const),
      ]),
    [snapshot.projects, snapshot.tags, snapshot.boards],
  );

  const edges = useMemo(
    () =>
      nameEdges(
        [
          ...toFlowEdges(snapshot.edges, {
            selectedIds: selectedEdgeIds,
            removedIds: liveRemoved,
            overrides: liveOverrides,
          }),
          // Derived, never persisted: a tag link is a `project_tags` row, not a `project_edges` one.
          ...toTagEdges(snapshot.tags, snapshot.projectTags, { activeSlug: activeTagSlug }),
          // Same rule for membership: a `board_projects` row, not a `project_edges` one — but it
          // is drawn from the same gesture as a dependency, so it is selectable and cuttable.
          ...toBoardEdges(snapshot.boards, snapshot.boardProjects, {
            activeSlug: activeBoardSlug,
            selectedIds: selectedEdgeIds,
            pendingIds: livePendingMembers,
            removedIds: liveRemovedMembers,
            overrides: liveOverrides,
          }),
        ],
        nodeNames,
      ),
    [
      nodeNames,
      snapshot.edges,
      snapshot.tags,
      snapshot.projectTags,
      snapshot.boards,
      snapshot.boardProjects,
      selectedEdgeIds,
      liveRemoved,
      liveOverrides,
      livePendingMembers,
      liveRemovedMembers,
      activeTagSlug,
      activeBoardSlug,
    ],
  );

  // A *region* being selected is not "the graph has a selection": the dim it triggers
  // (`canvas.css`) is meant to quieten the clouds around a chosen cloud, and picking a backdrop
  // must not fade the whole matrix.
  const hasSelection = useMemo(
    () => nodes.some((node) => node.selected === true && node.type !== "region"),
    [nodes],
  );

  // Stable identity (`setEditingBoardId` never changes), so `NODE_TYPES` below is built once and
  // React Flow never remounts a node because the map changed.
  const handleEditBoard = useCallback((boardId: string) => setEditingBoardId(boardId), []);
  const handleEditRegion = useCallback(
    (regionId: string) => setRegionParam(regionId),
    [setRegionParam],
  );

  /* ---------------------------------------------------------------- writes */

  // Every write on this canvas is optimistic, so a rejected one has to say so somewhere.
  // Until a toast host exists (docs/03 §5), the message is shown inline over the canvas —
  // `onError` still wins when the host passes one.
  const [error, setError] = useState<string | null>(null);
  /**
   * The quieter half of the same slot: "this project is already on that board" is the
   * user asking for a state the graph is already in, not a failure, so it is muted rather than
   * Terracotta and never reaches the host's `onError`.
   */
  const [notice, setNotice] = useState<string | null>(null);

  const report = useCallback(
    (message: string) => {
      onError?.(message);
      setNotice(null);
      setError(message);
    },
    [onError],
  );

  const notify = useCallback((message: string) => {
    setError(null);
    setNotice(message);
  }, []);

  const clearError = useCallback(() => {
    setError(null);
    setNotice(null);
  }, []);

  useEffect(() => {
    if (error === null) return;
    const timer = setTimeout(() => setError(null), ERROR_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [error]);

  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), ERROR_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  const dropFrom = (
    setter: (updater: (current: PendingPositions) => PendingPositions) => void,
    id: string,
  ): void => {
    setter((current) => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  };

  const dropPending = useCallback((id: string) => dropFrom(setPending, id), []);
  const dropTagPending = useCallback((id: string) => dropFrom(setTagPending, id), []);
  const dropBoardPending = useCallback((id: string) => dropFrom(setBoardPending, id), []);

  /* ----------------------------------------------------------- node sizes */

  /**
   * A corner drag is queued per node and flushed together, the same shape `flushPositions` and
   * `flushRegionBounds` have. Without it a single drag of a corner would be a hundred `update`s
   * and a hundred `revalidatePath` round trips.
   *
   * Two queues rather than one keyed by node id: a cloud's override is a single number and a
   * board's is two, and merging them would mean a type test on every flush.
   */
  const [sizeQueue] = useState(() => new Map<string, number>());
  const [boardSizeQueue] = useState(() => new Map<string, NodeSize>());

  const dropSizePending = useCallback((id: string) => {
    setSizePending((current) => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }, []);

  const dropBoardSizePending = useCallback((id: string) => {
    setBoardSizePending((current) => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }, []);

  const flushSizes = useMemo(
    () =>
      debounce(() => {
        const entries = [...sizeQueue.entries()];
        sizeQueue.clear();
        for (const [id, size] of entries) {
          void safeAction(() => updateProjectNodeStyle(id, { node_size: size })).then((result) => {
            if (result.ok) return;
            // The optimistic size goes; the cloud snaps back to the row, error chip beside it.
            dropSizePending(id);
            report(result.error.message);
          });
        }
      }, NODE_SIZE_SAVE_MS),
    [sizeQueue, dropSizePending, report],
  );

  const flushBoardSizes = useMemo(
    () =>
      debounce(() => {
        const entries = [...boardSizeQueue.entries()];
        boardSizeQueue.clear();
        for (const [id, size] of entries) {
          void safeAction(() =>
            updateBoardNodeStyle(id, {
              node_width: size.width,
              node_height: size.height,
            }),
          ).then((result) => {
            if (result.ok) return;
            dropBoardSizePending(id);
            report(result.error.message);
          });
        }
      }, NODE_SIZE_SAVE_MS),
    [boardSizeQueue, dropBoardSizePending, report],
  );

  useEffect(() => () => flushSizes.flush(), [flushSizes]);
  useEffect(() => () => flushBoardSizes.flush(), [flushBoardSizes]);

  /** Paint the new size now (`sizePending`), write it in 300 ms — the region bargain exactly. */
  const saveProjectSize = useCallback(
    (projectId: string, size: number) => {
      setSizePending((current) => new Map(current).set(projectId, size));
      sizeQueue.set(projectId, size);
      flushSizes();
    },
    [flushSizes, sizeQueue],
  );

  const saveBoardSize = useCallback(
    (boardIdValue: string, size: NodeSize) => {
      setBoardSizePending((current) => new Map(current).set(boardIdValue, size));
      boardSizeQueue.set(boardIdValue, size);
      flushBoardSizes();
    },
    [flushBoardSizes, boardSizeQueue],
  );

  /* -------------------------------------------------------------- regions */

  const dropRegionPending = useCallback((id: string) => {
    setRegionPending((current) => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }, []);

  /**
   * Geometry is queued per region and flushed together, the same shape `flushPositions` has.
   * A resize fires a change on every animation frame, so without this a single drag of a corner
   * would be a hundred `update`s and a hundred `revalidatePath` round trips.
   */
  const [regionQueue] = useState(() => new Map<string, RegionBounds>());

  const flushRegionBounds = useMemo(
    () =>
      debounce(() => {
        const entries = [...regionQueue.entries()];
        regionQueue.clear();
        for (const [id, bounds] of entries) {
          void safeAction(() => updateRegionBounds(id, bounds)).then((result) => {
            if (result.ok) return;
            // The optimistic geometry goes; the box snaps back to the row, error chip beside it.
            dropRegionPending(id);
            report(result.error.message);
          });
        }
      }, REGION_SAVE_MS),
    [regionQueue, dropRegionPending, report],
  );

  useEffect(() => () => flushRegionBounds.flush(), [flushRegionBounds]);

  /** Paint the new box now (`regionPending`), write it in 300 ms. Drag *and* resize land here. */
  const saveRegionBounds = useCallback(
    (regionId: string, bounds: RegionBounds) => {
      setRegionPending((current) => new Map(current).set(regionId, bounds));
      regionQueue.set(regionId, bounds);
      flushRegionBounds();
    },
    [flushRegionBounds, regionQueue],
  );

  /** The inline rename on the region's title chip. Optimistic through `regionOverrides`. */
  const setRegionOverride = useCallback((id: string, override: RegionOverride | null) => {
    setRegionOverrides((current) => {
      if (override === null) {
        if (!current.has(id)) return current;
        const next = new Map(current);
        next.delete(id);
        return next;
      }
      return new Map(current).set(id, { ...current.get(id), ...override });
    });
  }, []);

  const handleRegionRename = useCallback(
    (regionId: string, title: string) => {
      setRegionOverride(regionId, { title });
      void safeAction(() => updateRegion(regionId, { title })).then((result) => {
        if (result.ok) {
          clearError();
          return;
        }
        setRegionOverride(regionId, null);
        report(result.error.message);
      });
    },
    [setRegionOverride, report, clearError],
  );

  /**
   * `RegionDialog` previews every control as it is touched; the write it makes is its own
   * business (it debounces the opacity slider), and this only paints. The override is retired by
   * `pruneRegionOverrides` when the Realtime `UPDATE` catches up.
   */
  const handleRegionPreview = useCallback(
    (regionId: string, patch: RegionOverride) => setRegionOverride(regionId, patch),
    [setRegionOverride],
  );

  /**
   * Delete is confirm-less — a region owns nothing, so nothing can be lost — and answered with
   * six seconds of "Anular", which re-creates the box with the values it had. That is a better
   * bargain than a modal on every box, and the only reason it is safe is that a region can only
   * be *selected* through its title chip or its border (`RegionNode`), never by clicking a cloud.
   */
  const handleRegionDelete = useCallback(
    (regionId: string) => {
      const row = snapshot.regions.find((region) => region.id === regionId);
      if (row === undefined) return;

      setRemovedRegionIds((current) => new Set(current).add(regionId));
      if (editingRegionId === regionId) setRegionParam(null);

      void safeAction(() => deleteRegion(regionId)).then((result) => {
        if (result.ok) {
          clearError();
          setUndoneRegion(row);
          return;
        }
        setRemovedRegionIds((current) => filterIds(current, (id) => id !== regionId));
        report(result.error.message);
      });
    },
    [snapshot.regions, editingRegionId, setRegionParam, report, clearError],
  );

  /**
   * React Flow reports a Delete keypress over a selected node here. Only regions are
   * `deletable` (`graph-to-flow.ts`), so anything else that arrives is ignored rather than
   * guessed at.
   */
  const handleNodesDelete = useCallback(
    (deleted: CanvasNodeType[]) => {
      for (const node of deleted) {
        const regionId = regionIdFromNodeId(node.id);
        if (regionId !== null) handleRegionDelete(regionId);
      }
    },
    [handleRegionDelete],
  );

  /** "Anular": the same region, with the same values, drawn again. */
  const handleRegionUndo = useCallback(() => {
    const row = undoneRegion;
    if (row === null) return;
    setUndoneRegion(null);

    void safeAction(() =>
      createRegion({
        title: row.title,
        colour: row.colour,
        x: row.x,
        y: row.y,
        width: row.width,
        height: row.height,
      }),
    ).then((result) => {
      if (!result.ok) {
        report(result.error.message);
        return;
      }
      // `createRegion` deliberately takes no opacity/z-order (a new region starts at the column
      // defaults), so a restore that had either one puts them back in a second statement.
      if (row.opacity === 0.12 && row.z_index === 0) return;
      void safeAction(() =>
        updateRegion(result.id, { opacity: row.opacity, z_index: row.z_index }),
      ).then((patched) => {
        if (!patched.ok) report(patched.error.message);
      });
    });
  }, [undoneRegion, report]);

  useEffect(() => {
    if (undoneRegion === null) return;
    const timer = setTimeout(() => setUndoneRegion(null), ERROR_VISIBLE_MS);
    return () => clearTimeout(timer);
  }, [undoneRegion]);

  /**
   * The node-type map. Built here rather than above the component because the region's three
   * handlers are `useCallback`s of this render; every one of them is stable, so React Flow still
   * builds the map once and never remounts a node because it changed.
   *
   * Each extra prop is passed *beside* `data` rather than inside it, so a handler never
   * participates in the `sameData` identity check that lets `memo(BoardNode)` /
   * `memo(RegionNode)` skip a re-render.
   */
  const nodeTypes = useMemo<NodeTypes>(
    () => ({
      ...TAG_TYPES,
      cloud: (props: NodeProps<CloudNodeType>) => (
        <CloudNode {...props} onResize={editable ? saveProjectSize : undefined} />
      ),
      board: (props: NodeProps<BoardNodeType>) => (
        <BoardNode
          {...props}
          onEdit={editable ? handleEditBoard : undefined}
          onResize={editable ? saveBoardSize : undefined}
        />
      ),
      region: (props: NodeProps<RegionNodeType>) => (
        <RegionNode
          {...props}
          onResize={editable ? saveRegionBounds : undefined}
          onRename={editable ? handleRegionRename : undefined}
          onEdit={editable ? handleEditRegion : undefined}
        />
      ),
    }),
    [
      editable,
      handleEditBoard,
      handleEditRegion,
      saveRegionBounds,
      handleRegionRename,
      saveProjectSize,
      saveBoardSize,
    ],
  );

  // Positions are queued per project and flushed together, so dragging three clouds in a
  // row is three writes at the end rather than three writes plus three revalidations.
  const [positionQueue] = useState(() => new Map<string, { x: number; y: number }>());

  const flushPositions = useMemo(
    () =>
      debounce(() => {
        const entries = [...positionQueue.entries()];
        positionQueue.clear();
        for (const [id, position] of entries) {
          // The queue is keyed by *node* id, which is namespaced (`tag:<uuid>`, `board:<uuid>`),
          // so one queue serves all three writers and a tag or a board can never be saved as a
          // project.
          const tagId = tagIdFromNodeId(id);
          if (tagId !== null) {
            void safeAction(() => updateTagPosition(tagId, position)).then((result) => {
              if (result.ok) return;
              dropTagPending(tagId);
              report(result.error.message);
            });
            continue;
          }
          const boardId = boardIdFromNodeId(id);
          if (boardId !== null) {
            void safeAction(() => updateBoardPosition(boardId, position)).then((result) => {
              if (result.ok) return;
              dropBoardPending(boardId);
              report(result.error.message);
            });
            continue;
          }
          void safeAction(() => updateProjectPosition(id, position)).then((result) => {
            if (result.ok) return;
            dropPending(id);
            report(result.error.message);
          });
        }
      }, POSITION_SAVE_MS),
    [positionQueue, dropPending, dropTagPending, dropBoardPending, report],
  );

  useEffect(() => () => flushPositions.flush(), [flushPositions]);

  const handleNodeDragStop = useCallback(
    (_event: unknown, node: CanvasNodeType) => {
      const position = { x: node.position.x, y: node.position.y };
      // A region is saved as a box, not a point, so it leaves through its own queue.
      const regionId = regionIdFromNodeId(node.id);
      if (regionId !== null) {
        saveRegionBounds(regionId, {
          ...position,
          width: node.width ?? node.measured?.width ?? 0,
          height: node.height ?? node.measured?.height ?? 0,
        });
        return;
      }
      const tagId = tagIdFromNodeId(node.id);
      const boardId = boardIdFromNodeId(node.id);
      if (tagId !== null) setTagPending((current) => new Map(current).set(tagId, position));
      else if (boardId !== null)
        setBoardPending((current) => new Map(current).set(boardId, position));
      else setPending((current) => new Map(current).set(node.id, position));
      positionQueue.set(node.id, position);
      flushPositions();
    },
    [flushPositions, positionQueue, saveRegionBounds],
  );

  /**
   * Is this pair already a membership? Pending links count: dropping the same wire twice before
   * the first INSERT lands must still be answered with the notice, not a second write.
   */
  const isBoardMember = useCallback(
    (boardId: string, projectId: string) => {
      const id = boardEdgeId(boardId, projectId);
      return memberEdgeIds.has(id) || livePendingMembers.has(id);
    },
    [memberEdgeIds, livePendingMembers],
  );

  const handleConnect = useCallback(
    (connection: Connection) => {
      void connectNodes(connection, {
        createEdge: (source, target) => safeAction(() => createEdge(source, target)),
        addProjectToBoard: (boardId, projectId) =>
          safeAction(() => addProjectToBoard(boardId, projectId)),
        isBoardMember,
        onError: report,
        onNotice: notify,
        onSuccess: clearError,
        // Draw the dashed edge on the spot; the reducer confirms it from the `board_projects`
        // INSERT a moment later, and the returned undo runs only if the write is refused.
        onBoardLinkOptimistic: (link) => {
          const id = boardEdgeId(link.boardId, link.projectId);
          setPendingMemberIds((current) => new Set(current).add(id));
          return () =>
            setPendingMemberIds((current) => filterIds(current, (other) => other !== id));
        },
      });
    },
    [report, notify, clearError, isBoardMember],
  );

  /**
   * While a wire is being dragged *out of a board card* it wears the board's colour and
   * the membership dash, so the gesture looks like the edge it is about to create rather than
   * like a Teal dependency. State rather than a derived style: React Flow takes
   * `connectionLineStyle` as a prop, and the drag has already started by the time we know.
   */
  const handleConnectStart = useCallback(
    (_event: unknown, params: { nodeId: string | null }) => {
      const id = params.nodeId === null ? null : boardIdFromNodeId(params.nodeId);
      if (id === null) {
        setConnectColour(null);
        return;
      }
      const board = snapshot.boards.find((candidate) => candidate.id === id);
      setConnectColour(board === undefined ? null : TAG_SWATCH[tagColour(board.colour)]);
    },
    [snapshot.boards],
  );

  const handleConnectEnd = useCallback(() => setConnectColour(null), []);

  const connectionLineStyle = useMemo(
    () =>
      connectColour === null
        ? CONNECTION_LINE_STYLE
        : { stroke: connectColour, strokeWidth: 2, strokeDasharray: BOARD_CONNECTION_DASH },
    [connectColour],
  );

  /**
   * One Delete keypress, two meanings — told apart by the edge id alone (`splitEdgeCut`):
   * a bare uuid is a `project_edges` row, `board-edge:<boardId>:<projectId>` is a membership.
   *
   * Both are optimistic through *our* sets rather than React Flow's: the edge array is derived
   * from the snapshot on every render, so React Flow's own removal is overwritten immediately and
   * the id in `removedEdgeIds` / `removedMemberIds` is what actually keeps the wire off screen.
   * A refused write drops its id and the edge comes straight back, with the error chip beside it.
   */
  const handleEdgesDelete = useCallback(
    (deleted: Edge[]) => {
      const { projectEdgeIds, boardLinks } = splitEdgeCut(deleted.map((edge) => edge.id));

      if (projectEdgeIds.length > 0) {
        setRemovedEdgeIds((current) => new Set([...current, ...projectEdgeIds]));

        for (const id of projectEdgeIds) {
          void safeAction(() => deleteEdge(id)).then((result) => {
            if (result.ok) return;
            setRemovedEdgeIds((current) => filterIds(current, (other) => other !== id));
            report(result.error.message);
          });
        }
      }

      if (boardLinks.length === 0) return;

      const cutIds = boardLinks.map((link) => link.edgeId);
      setCutInFlightIds((current) => new Set([...current, ...cutIds]));
      setRemovedMemberIds((current) => new Set([...current, ...cutIds]));
      // Cutting a link that was still optimistic: drop it from the pending set as well, so the
      // wire disappears now instead of waiting for the realtime round trip.
      setPendingMemberIds((current) => filterIds(current, (id) => !cutIds.includes(id)));
      // A cut edge cannot stay selected, or the next Delete would try to cut it again.
      setSelectedEdgeIds((current) => filterIds(current, (id) => !cutIds.includes(id)));

      for (const link of boardLinks) {
        void safeAction(() => removeProjectFromBoard(link.boardId, link.projectId)).then(
          (result) => {
            setCutInFlightIds((current) => filterIds(current, (other) => other !== link.edgeId));
            if (result.ok) return;
            setRemovedMemberIds((current) => filterIds(current, (other) => other !== link.edgeId));
            report(result.error.message);
          },
        );
      }
    },
    [report],
  );

  /* ------------------------------------------------------------ edge editor */

  /**
   * The line the editor is open on, read straight out of the snapshot (with the live preview
   * laid over it) rather than copied into state when it opened: a line renamed in another tab
   * while the panel sits open must not be silently overwritten by a stale copy.
   *
   * `null` also covers "the row went away" — cut in another tab, or its project archived — and
   * the panel simply stops rendering.
   */
  const editingEdge = useMemo<EdgeEditorTarget | null>(() => {
    if (editingEdgeId === null) return null;
    const override = liveOverrides.get(editingEdgeId);
    const link = parseBoardEdgeId(editingEdgeId);

    if (link !== null) {
      const row = snapshot.boardProjects.find(
        (member) => member.board_id === link.boardId && member.project_id === link.projectId,
      );
      if (row === undefined) return null;
      return {
        id: editingEdgeId,
        family: "board",
        // A membership has one meaning, so the field is not shown; the value is inert.
        kind: "relates_to",
        label: (override?.label !== undefined ? override.label : row.label) ?? "",
        style: override?.style ?? readEdgeStyle(row.style),
      };
    }

    const row = snapshot.edges.find((edge) => edge.id === editingEdgeId);
    if (row === undefined) return null;
    return {
      id: editingEdgeId,
      family: "project",
      kind: override?.kind ?? row.kind,
      label: (override?.label !== undefined ? override.label : row.label) ?? "",
      style: override?.style ?? readEdgeStyle(row.style),
    };
  }, [editingEdgeId, liveOverrides, snapshot.edges, snapshot.boardProjects]);

  const setOverride = useCallback((id: string, override: EdgeOverride | null) => {
    setEdgeOverrides((current) => {
      if (override === null) {
        if (!current.has(id)) return current;
        const next = new Map(current);
        next.delete(id);
        return next;
      }
      return new Map(current).set(id, override);
    });
  }, []);

  /** A tag edge is picker-only, so it has nothing to edit. */
  const openEdgeEditor = useCallback(
    (edgeId: string) => {
      if (!editable || isTagEdgeId(edgeId)) return;
      setEditingEdgeId(edgeId);
    },
    [editable],
  );

  const handleEdgeDoubleClick = useCallback(
    (_event: unknown, edge: Edge) => openEdgeEditor(edge.id),
    [openEdgeEditor],
  );

  /** Paint the draft now; nothing is written until Save. */
  const handleEdgePreview = useCallback(
    (patch: EdgeEditPatch) => {
      if (editingEdgeId === null) return;
      setOverride(editingEdgeId, { kind: patch.kind, label: patch.label, style: patch.style });
    },
    [editingEdgeId, setOverride],
  );

  /** Cancel / Esc: the preview goes away with the panel, so the line snaps back to the row. */
  const handleEdgeEditorClose = useCallback(() => {
    if (editingEdgeId !== null) setOverride(editingEdgeId, null);
    setEditingEdgeId(null);
  }, [editingEdgeId, setOverride]);

  /**
   * Save is optimistic like every other write here: the override stays on screen until the
   * Realtime `UPDATE` catches up with it (`pruneEdgeOverrides`), and a refused write drops it so
   * the line snaps back with the error chip beside it.
   */
  const handleEdgeSave = useCallback(
    (patch: EdgeEditPatch) => {
      const id = editingEdgeId;
      if (id === null) return;

      setOverride(id, { kind: patch.kind, label: patch.label, style: patch.style });
      setEditingEdgeId(null);

      const link = parseBoardEdgeId(id);
      const write =
        link === null
          ? safeAction(() =>
              updateEdge(id, { kind: patch.kind, label: patch.label, style: patch.style }),
            )
          : // A spoke has no kind — `board_projects` stores membership, text and style only.
            safeAction(() =>
              updateBoardLink(link.boardId, link.projectId, {
                label: patch.label,
                style: patch.style,
              }),
            );

      void write.then((result) => {
        if (result.ok) {
          clearError();
          return;
        }
        setOverride(id, null);
        report(result.error.message);
      });
    },
    [editingEdgeId, setOverride, report, clearError],
  );

  /**
   * The panel's "Cortar" button is the Delete key by another name: it goes through the very same
   * `handleEdgesDelete`, so one cut path serves the keyboard, the panel and both edge families.
   */
  const handleEdgeEditorDelete = useCallback(() => {
    const id = editingEdgeId;
    if (id === null) return;
    setEditingEdgeId(null);
    setOverride(id, null);
    setSelectedEdgeIds((current) => filterIds(current, (other) => other !== id));
    handleEdgesDelete([{ id, source: "", target: "" }]);
  }, [editingEdgeId, setOverride, handleEdgesDelete]);

  /**
   * `Enter` on a selected line opens its editor, the counterpart of `Delete` cutting it.
   * Exactly one selected edge, or there is no single line to describe; and never while a text
   * field has focus, or typing in the panel would reopen it.
   */
  useEffect(() => {
    if (editingEdgeId !== null || editingBoardId !== null || editingRegionId !== null) return;
    if (selectedEdgeIds.size !== 1) return;

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Enter" || event.metaKey || event.ctrlKey || event.altKey) return;
      const active = document.activeElement;
      if (
        active instanceof HTMLInputElement ||
        active instanceof HTMLTextAreaElement ||
        active instanceof HTMLSelectElement ||
        (active instanceof HTMLElement && active.isContentEditable)
      ) {
        return;
      }
      // Enter on a button inside an open dialog (the palette, help…) belongs to it.
      if (hasOpenOverlay()) return;
      const [only] = [...selectedEdgeIds];
      if (only === undefined) return;
      event.preventDefault();
      openEdgeEditor(only);
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedEdgeIds, editingEdgeId, editingBoardId, editingRegionId, openEdgeEditor]);

  /* --------------------------------------------------------------- changes */

  const handleNodesChange = useCallback((changes: NodeChange<CanvasNodeType>[]) => {
    setNodes((current) => applyNodeChanges(changes, current));
  }, []);

  // Edges are fully derived, so only selection is worth keeping; `remove` arrives through
  // `onEdgesDelete`, which owns the optimistic hide.
  const handleEdgesChange = useCallback((changes: EdgeChange<Edge>[]) => {
    const selections = changes.filter((change) => change.type === "select");
    if (selections.length === 0) return;

    setSelectedEdgeIds((current) => {
      const next = new Set(current);
      for (const change of selections) {
        if (change.selected) next.add(change.id);
        else next.delete(change.id);
      }
      return next;
    });
  }, []);

  /* -------------------------------------------------------------- selection */

  const setProjectParam = useCallback(
    (projectId: string | null) => {
      const params = new URLSearchParams(searchParams.toString());
      if (projectId === null) params.delete(PROJECT_PARAM);
      else params.set(PROJECT_PARAM, projectId);
      const query = params.toString();
      replaceUrl(homeUrl(query));
    },
    [searchParams],
  );

  /**
   * `?tag` and `?board` are mutually exclusive: both dim the same clouds, so setting
   * one always clears the other. One writer for both keeps that rule in a single place.
   */
  const setFocusParam = useCallback(
    (param: typeof TAG_PARAM | typeof BOARD_PARAM, slug: string | null) => {
      const params = new URLSearchParams(searchParams.toString());
      params.delete(TAG_PARAM);
      params.delete(BOARD_PARAM);
      if (slug !== null) params.set(param, slug);
      const query = params.toString();
      replaceUrl(homeUrl(query));
    },
    [searchParams],
  );

  const setTagParam = useCallback(
    (slug: string | null) => setFocusParam(TAG_PARAM, slug),
    [setFocusParam],
  );

  const setBoardParam = useCallback(
    (slug: string | null) => setFocusParam(BOARD_PARAM, slug),
    [setFocusParam],
  );

  const handleNodeClick = useCallback(
    (_event: unknown, node: CanvasNodeType) => {
      // A tag pill is a filter, not a destination: clicking it highlights its projects and
      // clicking the same one again clears the highlight.
      if (node.type === "tag") {
        setTagParam(node.data.slug === activeTagSlug ? null : node.data.slug);
        return;
      }
      // A board card is a group focus, not a destination: clicking it lights its members and
      // clicking the same one again clears the focus.
      if (node.type === "board") {
        setBoardParam(node.data.slug === activeBoardSlug ? null : node.data.slug);
        return;
      }
      // A region selects (so it can be resized or deleted) and does nothing else: it
      // names no project, so it must not open the slide-over or touch `?project=`.
      if (node.type === "region") return;
      onSelectProject?.(node.id);
      setProjectParam(node.id);
    },
    [onSelectProject, setProjectParam, setTagParam, setBoardParam, activeTagSlug, activeBoardSlug],
  );

  /**
   * Double-click opens the editor — the hover glyph does the same thing.
   *
   * On a region this fires for the *frame* only: the title chip stops the event and starts the
   * inline rename instead (`RegionNode`), so the cheap gesture renames and the deliberate one
   * opens the panel.
   */
  const handleNodeDoubleClick = useCallback(
    (_event: unknown, node: CanvasNodeType) => {
      if (!editable) return;
      if (node.type === "board") {
        setEditingBoardId(node.data.boardId);
        return;
      }
      if (node.type === "region") setRegionParam(node.data.regionId);
    },
    [editable, setRegionParam],
  );

  // React Flow's own keyboard handler only *selects* a node on Enter/Space; it never
  // calls `onNodeClick`, so a keyboard user could not open a project at all. This window listener
  // (capture, so it runs before the node's own handler) turns Enter/Space on a focused node into
  // the same click. Tag/board nodes toggle their focus; a region still needs the dialog.
  // A native control inside a node (an edit button, a link) keeps its own keys — see
  // `keydownCameFromNodeControl` in `keyboard.ts` (it used to hijack them).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (event.defaultPrevented) return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      if (keydownCameFromNodeControl(target)) return;
      const wrapper = target.closest<HTMLElement>(".react-flow__node");
      const id = wrapper?.getAttribute("data-id") ?? null;
      if (id === null) return;
      const node = getNode(id);
      if (node === undefined) return;
      event.preventDefault();
      event.stopPropagation();
      handleNodeClick(event, node);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [getNode, handleNodeClick]);

  // Esc clears the highlight. Bound on the window rather than the pane because the pointer is
  // usually over a cloud (or the minimap) when the user gives up on a filter.
  useEffect(() => {
    if (activeTagSlug === null && activeBoardSlug === null) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      // The dialog and the edge editor own Esc while either is open, or closing one would also
      // drop the tag/board focus behind it. The same for any stacked overlay (the
      // slide-over, the palette, the inbox…): their Esc must not silently clear the canvas focus.
      if (
        event.key !== "Escape" ||
        editingBoardId !== null ||
        editingEdgeId !== null ||
        editingRegionId !== null ||
        hasOpenOverlay()
      ) {
        return;
      }
      setFocusParam(TAG_PARAM, null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    activeTagSlug,
    activeBoardSlug,
    editingBoardId,
    editingEdgeId,
    editingRegionId,
    setFocusParam,
  ]);

  const handlePaneClick = useCallback(() => {
    onSelectProject?.(null);
    if (searchParams.get(PROJECT_PARAM) !== null) setProjectParam(null);
    // A click on empty canvas also drops the tag/board focus, the same as Esc: a
    // stray click on a board card used to leave the whole canvas dimmed with no visible way out
    // (it looked like a broken page).
    if (activeTagSlug !== null || activeBoardSlug !== null) setFocusParam(TAG_PARAM, null);
  }, [
    onSelectProject,
    searchParams,
    setProjectParam,
    activeTagSlug,
    activeBoardSlug,
    setFocusParam,
  ]);

  /* --------------------------------------------------------------- viewport */

  const saveViewport = useMemo(
    () => debounce((viewport: Viewport) => writeViewport(viewport), VIEWPORT_SAVE_MS),
    [],
  );

  useEffect(() => () => saveViewport.flush(), [saveViewport]);

  // `NewProjectButton` reads this outside React to place a fresh cloud where the
  // user is actually looking; the midpoint of the pane's own bounding rect, converted through
  // `screenToFlowPosition`, is "flow space" regardless of pan/zoom.
  const publishViewportCenter = useCallback(() => {
    const container = containerRef.current;
    if (container === null) return;
    const rect = container.getBoundingClientRect();
    const center = screenToFlowPosition({
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    });
    setViewportCenter(center.x, center.y);
  }, [screenToFlowPosition]);

  /**
   * The view the canvas opened on, and for which shape (phone or not). It is computed
   * for this pane, not chosen, so it is never saved: a saved opening was re-applied on the next
   * load at another window size, where it showed one card or none.
   */
  const openedRef = useRef<{ readonly phone: boolean; readonly viewport: Viewport } | null>(null);

  const handleMoveEnd = useCallback(
    (_event: unknown, viewport: Viewport) => {
      const opened = openedRef.current;
      if (opened === null || !sameViewport(viewport, opened.viewport)) saveViewport(viewport);
      publishViewportCenter();
    },
    [saveViewport, publishViewportCenter],
  );

  /*
   * The opening view. It waits for React Flow to have *measured* every node (and its
   * own pane): `onInit` fires on a 1 ms timer once d3-zoom is ready, which in the production build
   * often is before the nodes are measured, and the `fitView` prop then ran afterwards and
   * replaced whatever `onInit` had chosen with the middle of the graph's box — empty canvas when
   * the projects sit in two groups — and saved it. Now there is no `fitView` prop; this effect is
   * the only thing that moves the camera before the user does.
   *
   * Invariant: it applies the candidates of `openingCandidates` in order (desktop:
   * "Ver tudo", then the readable opening; phone: the saved view, the readable opening, "Ver tudo") and stops at the first whose *applied* viewport shows a node, so
   * the canvas never opens on empty space while there are nodes. The hydration pass renders the
   * desktop shape and a phone flips right after: a flip before the user has moved opens again.
   * A layout effect, so the measured nodes are not painted once at the default viewport first.
   */
  useLayoutEffect(() => {
    if (!nodesMeasured || !panZoomReady || paneWidth <= 0 || paneHeight <= 0) return;
    const opened = openedRef.current;
    if (
      opened !== null &&
      (opened.phone === phone || !sameViewport(getViewport(), opened.viewport))
    ) {
      return;
    }
    const size = { width: paneWidth, height: paneHeight };
    const boxes = focusCandidates(flowStore.getState().nodeLookup.values());
    // `localStorage` can only be read in the browser, so the restore happens here rather than as
    // a `defaultViewport` (which would break hydration).
    const views = openingCandidates({ stored: readViewport(), candidates: boxes, size, phone });
    if (views.length === 0) return;
    void (async () => {
      for (const view of views) {
        openedRef.current = { phone, viewport: view.viewport };
        await setViewport(view.viewport);
        const applied = getViewport();
        openedRef.current = { phone, viewport: applied };
        if (viewportShowsNodes(applied, size, boxes)) break;
      }
      publishViewportCenter();
    })();
  }, [
    nodesMeasured,
    panZoomReady,
    paneWidth,
    paneHeight,
    phone,
    flowStore,
    getViewport,
    setViewport,
    publishViewportCenter,
  ]);

  /*
   * "Ver tudo" (the button and the 0 key, phone and desktop alike). Every node in view, but
   * never further out than the zoom where the narrowest cloud still holds a readable name
   * (`minReadableZoom`): it used to fit down to 0.15, where names broke mid-word and shrank to
   * "Fenn", and on a phone it stopped at the opening's 0.45, so it only panned. When the graph
   * does not fit at that floor it stops there on the busiest part, and a notice says how many
   * projects are left off screen. Pressed again before the view moves, it fits everything down
   * to React Flow's floor (the names shorten, never break; a tile too small shows none).
   */
  const floorFitRef = useRef<Viewport | null>(null);
  // The notice this button wrote, so a later full fit clears that one only,
  // never an unrelated notice still on screen ("já pertence ao quadro").
  const fitNoticeRef = useRef<string | null>(null);
  const fitAll = useCallback((): void => {
    const state = flowStore.getState();
    const size = { width: state.width, height: state.height };
    const nodes = focusCandidates(state.nodeLookup.values());
    const projects = projectBoxes(state.nodeLookup.values());
    const last = floorFitRef.current;
    const again = last !== null && sameViewport(getViewport(), last);
    // On desktop "Ver tudo" is what the canvas opens on: everything, however small (the
    // overview form keeps names legible). The two-step readable floor stays on the phone.
    const floor = again || !phone ? FIT_ALL_MIN_ZOOM : minReadableZoom(projects);
    const fit = readableFitViewport(nodes, projects, size, floor);
    if (fit === null) return;
    floorFitRef.current = !again && fit.offscreen > 0 ? fit.viewport : null;
    void setViewport(fit.viewport);
    // Everything in view: a count left from the press before is no longer true.
    if (fit.offscreen > 0) {
      const message = offscreenNotice(fit.offscreen, !again);
      fitNoticeRef.current = message;
      notify(message);
    } else {
      const mine = fitNoticeRef.current;
      fitNoticeRef.current = null;
      setNotice((current) => (current !== null && current === mine ? null : current));
    }
  }, [flowStore, getViewport, setViewport, notify, phone]);

  // "Ver tudo" from the keyboard. Window-level like the Esc handler above; never while typing,
  // never with a modifier, never under an open overlay.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== FIT_ALL_KEY || event.defaultPrevented) return;
      if (isShortcutBlocked(event)) return;
      event.preventDefault();
      fitAll();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [fitAll]);

  /* ----------------------------------------------------------------- render */

  return (
    <CanvasClockContext value={now}>
      {/* How a line asks to be edited. Stable identity, so `EDGE_TYPES` stays a module
          constant and React Flow never remounts an edge because the handler changed. */}
      <EdgeEditContext value={editable ? openEdgeEditor : null}>
        <div
          ref={containerRef}
          className={`torrelume-canvas${hasSelection ? " torrelume-canvas--has-selection" : ""}`}
          data-testid="torrelume-canvas"
        >
          <ReactFlow<CanvasNodeType, Edge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={EDGE_TYPES}
            onNodesChange={handleNodesChange}
            onEdgesChange={handleEdgesChange}
            onNodeDragStop={handleNodeDragStop}
            onNodeClick={handleNodeClick}
            onNodeDoubleClick={handleNodeDoubleClick}
            onEdgeDoubleClick={editable ? handleEdgeDoubleClick : undefined}
            onPaneClick={handlePaneClick}
            onConnect={handleConnect}
            onConnectStart={handleConnectStart}
            onConnectEnd={handleConnectEnd}
            isValidConnection={isConnectable}
            onEdgesDelete={handleEdgesDelete}
            onNodesDelete={handleNodesDelete}
            onMoveEnd={handleMoveEnd}
            ariaLabelConfig={ARIA_LABEL_CONFIG}
            defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
            connectionLineStyle={connectionLineStyle}
            // A cloud has no inherent "in" side, so either handle may end a drag; `strict`
            // would accept the left handle only and reject three quarters of the gesture.
            connectionMode={ConnectionMode.Loose}
            // Deliberately *smaller* than a max-size cloud's own radius. Every node
            // carries a full-size `drop` handle, so a release over a node is resolved by the
            // box under the pointer; this only governs a release over empty canvas, where the
            // old 160 let a drop next to a cloud attach to it (`connect.ts`).
            connectionRadius={CONNECTION_RADIUS}
            deleteKeyCode={deleteKeyCode === null ? null : [...deleteKeyCode]}
            nodesDraggable={nodesDraggable}
            nodesConnectable={nodesConnectable}
            // Every edge used to be a tab stop (`<g aria-label="Edge from …">`)
            // with `outline: none`, so a 300-edge graph put dozens of invisible stops between the
            // top bar and the nodes. Nodes stay keyboardable and ring on focus
            // (`canvas.css`); an edge is selected with the pointer and then Enter opens it.
            edgesFocusable={false}
            elevateNodesOnSelect
            elevateEdgesOnSelect
            onlyRenderVisibleElements
            nodeDragThreshold={2}
            minZoom={0.15}
            maxZoom={2.5}
            proOptions={PRO_OPTIONS}
            colorMode="dark"
            aria-label={tr("Project canvas")}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={28}
              size={1}
              color="var(--color-border)"
              bgColor="var(--color-bg)"
            />
            <Controls showInteractive={false} showFitView={false} position="bottom-left">
              {/* Our own "Ver tudo" (`fitAll`), in the place and with the class of React
                  Flow's, which could only fit down to a fixed zoom. */}
              <ControlButton
                className="react-flow__controls-fitview"
                onClick={fitAll}
                title={tr("View all (0)")}
                aria-label={tr("View all")}
                aria-keyshortcuts={FIT_ALL_KEY}
              >
                <FitAllIcon />
              </ControlButton>
            </Controls>
            <MiniMap<CanvasNodeType>
              pannable
              zoomable
              position="bottom-right"
              nodeColor={MINIMAP_NODE_COLOUR}
              nodeStrokeColor={MINIMAP_STROKE}
              nodeStrokeWidth={2}
              nodeBorderRadius={8}
              maskColor={MINIMAP_MASK}
              bgColor={MINIMAP_BG}
              ariaLabel={tr("Canvas map")}
            />

            {/* The Realtime status chip lives in the top bar (docs/03 §5, §7). */}
          </ReactFlow>

          {/* The six-second safety net behind a confirm-less delete. It shares the
            bottom-centre slot with the error/notice chips and yields to an error. */}
          {undoneRegion === null || error !== null ? null : (
            <p data-testid="region-undo" className="torrelume-canvas__undo">
              {/* No " · " between the two (ADR-0022): the slot's gap spaces them. */}
              <span>{tr("Region removed.")}</span>
              <button type="button" onClick={handleRegionUndo}>
                {tr("Undo")}
              </button>
            </p>
          )}

          {/* The live region is always in the page, so a screen reader hears
              a notice that appears; a region mounted with its text already in it is often not
              announced. The chip below is what the eye reads. */}
          <p role="status" className="sr-only">
            {notice === null || error !== null || undoneRegion !== null ? "" : notice}
          </p>
          {notice === null || error !== null || undoneRegion !== null ? null : (
            // Quieter than the failure chip: muted, no `role="alert"` shouting, same slot.
            <p aria-hidden="true" data-testid="canvas-notice" className="torrelume-canvas__notice">
              {notice}
            </p>
          )}

          {error === null ? null : (
            // docs/03 §5 — failures are Terracotta (sans, ADR-0022). Bottom-centre, clear of the
            // zoom controls on the left and the minimap on the right.
            <p role="alert" data-testid="canvas-error" className="torrelume-canvas__error">
              {error}
            </p>
          )}

          {snapshot.projects.length === 0 ? (
            <EmptyCanvas firstSteps={firstSteps} owner={owner} />
          ) : null}

          {/* The slide-over is rendered by `Workspace`: a master-list row click
            opens the same `?project=&task=` panel, so it cannot live inside the canvas. */}

          {/* The board editor. It portals to `document.body`, so rendering it here costs
            the canvas no stacking context and keeps the board's rows one prop away. */}
          {!editable || editingBoardId === null ? null : (
            <BoardDialog
              boardId={editingBoardId}
              boards={snapshot.boards}
              projects={snapshot.projects}
              boardProjects={snapshot.boardProjects}
              imageUrl={snapshot.boardImageUrls[editingBoardId] ?? null}
              onClose={() => setEditingBoardId(null)}
            />
          )}

          {/* The region panel. Portals like `BoardDialog`; every control previews on
            the canvas through `regionOverrides` before (and while) it is written. */}
          {!editable || editingRegionId === null ? null : (
            <RegionDialog
              regionId={editingRegionId}
              regions={snapshot.regions}
              overrides={liveRegionOverrides}
              onPreview={handleRegionPreview}
              onDelete={handleRegionDelete}
              onClose={() => setRegionParam(null)}
              onError={report}
            />
          )}

          {/* The line editor. Portals to `document.body` like `BoardDialog`, so it is
            never trapped under the React Flow pane's stacking context. */}
          {!editable || editingEdge === null ? null : (
            <EdgeEditor
              key={editingEdge.id}
              target={editingEdge}
              onPreview={handleEdgePreview}
              onSave={handleEdgeSave}
              onDelete={handleEdgeEditorDelete}
              onClose={handleEdgeEditorClose}
            />
          )}
        </div>
      </EdgeEditContext>
    </CanvasClockContext>
  );
}

/**
 * React Flow needs its provider above anything that calls `useReactFlow`, and having it here
 * (rather than in the page) keeps the canvas a single drop-in for the list/canvas toggle
 * around it.
 */
export function CanvasView(props: CanvasViewProps) {
  return (
    <ReactFlowProvider>
      <CanvasFlow {...props} />
    </ReactFlowProvider>
  );
}
