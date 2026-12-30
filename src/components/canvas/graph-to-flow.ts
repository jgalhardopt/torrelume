/**
 * Pure translation from a `GraphSnapshot` to React Flow's `nodes` / `edges`.
 *
 * Kept out of `CanvasView` on purpose: this is the part with real rules (edge painting per
 * `edge_kind`, optimistic drag positions, what survives a re-derive) and it is testable
 * without mounting React Flow, jsdom or a Supabase client.
 */
import { tr } from "@/i18n/canvas";
import type { Edge, HandleType, Node } from "@xyflow/react";
import { MarkerType, Position } from "@xyflow/react";
import { TAG_SWATCH, tagColour } from "@/components/tags/tag-colour";
import type { EdgeKind } from "@/lib/contracts/common";
import type {
  BoardImageUrlsById,
  BoardProjectRow,
  BoardRow,
  CoverUrlsById,
  GraphSnapshot,
  ProjectEdgeRow,
  ProjectRow,
  ProjectStats,
  ProjectTagRow,
  RegionRow,
  TagRow,
} from "@/lib/data/types";
import { boardPosition, sortRegions, tagPosition } from "@/lib/data/types";
import { cloudStyle } from "./cloud-style";
import { edgeLabelText, readEdgeStyle, resolveEdgeStyle, type EdgeStyle } from "./edge-style";
import { COLOR } from "@/lib/theme/tokens";

export type CloudNodeData = {
  readonly name: string;
  readonly summary: string | null;
  readonly stats: ProjectStats;
  /**
   * A short-lived signed URL for the cover thumb in the private `project-covers`
   * bucket, straight out of `GraphSnapshot.coverUrls`. `null` when the project has no cover or
   * the server could not sign it. No cache-buster is needed: the signature already differs on
   * every render.
   */
  readonly coverThumbUrl: string | null;
  /**
   * `projects.cover_opacity` (docs/01 §9.11), 0.10–1.00. Carried in `data` rather than
   * read off the row in `CloudNode` because the node component never sees the row, and painted
   * through one CSS custom property so a change is a repaint, not a re-layout.
   */
  readonly coverOpacity: number;
};

export type CloudNodeType = Node<CloudNodeData, "cloud">;

/** A floating tag pill. `projectCount` drives the "n" suffix on the pill. */
export type TagNodeData = {
  readonly tagId: string;
  readonly name: string;
  readonly slug: string;
  readonly colour: string;
  readonly projectCount: number;
  /** True while `?tag=<slug>` names this tag, i.e. this pill is the one filtering the canvas. */
  readonly active: boolean;
};

export type TagNodeType = Node<TagNodeData, "tag">;

/**
 * A board title card: a title, a dimmed image and the number of projects it groups.
 * `active` is true while `?board=<slug>` names this board, i.e. this card is the group in focus.
 */
export type BoardNodeData = {
  readonly boardId: string;
  readonly title: string;
  readonly slug: string;
  readonly colour: string;
  readonly projectCount: number;
  /** Signed image-thumb URL from `GraphSnapshot.boardImageUrls`, or `null`. */
  readonly imageUrl: string | null;
  readonly active: boolean;
  /** `boards.image_opacity` (docs/01 §9.11), 0.10–1.00. */
  readonly imageOpacity: number;
};

export type BoardNodeType = Node<BoardNodeData, "board">;

/**
 * A background region: a translucent rectangle drawn *behind* everything else so the
 * eye reads "this corner of the canvas is Studio".
 *
 * It carries no counts and no links, because it owns none: `opacity` is the fill alpha the owner
 * chose and the border is painted at twice it (`RegionNode`), and `title` may legitimately be
 * empty — a region is created first and named after.
 */
export type RegionNodeData = {
  readonly regionId: string;
  readonly title: string;
  readonly colour: string;
  readonly opacity: number;
};

export type RegionNodeType = Node<RegionNodeData, "region">;

/** Anything React Flow renders on the torrelume canvas. */
export type CanvasNodeType = CloudNodeType | TagNodeType | BoardNodeType | RegionNodeType;

export type PendingPositions = ReadonlyMap<string, { readonly x: number; readonly y: number }>;

/* -------------------------------------------------------------------------- */
/* Tag node ids                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Tag node ids are namespaced.
 *
 * A tag id and a project id are both uuids, so without a prefix nothing downstream —
 * `connect.ts`, `onNodeDragStop`, `onNodeClick` — could tell a dropped wire ending on a tag
 * from one ending on a cloud. The prefix makes "is this a tag?" a string test that cannot be
 * fooled by a collision.
 */
export const TAG_NODE_PREFIX = "tag:";

export const tagNodeId = (tagId: string): string => `${TAG_NODE_PREFIX}${tagId}`;

export const isTagNodeId = (nodeId: string): boolean => nodeId.startsWith(TAG_NODE_PREFIX);

/** The tag's own uuid, or `null` when the id is not a tag node id. */
export const tagIdFromNodeId = (nodeId: string): string | null =>
  isTagNodeId(nodeId) ? nodeId.slice(TAG_NODE_PREFIX.length) : null;

/**
 * Board node ids are namespaced for the same reason tag node ids are: a board id and a project
 * id are both uuids, and `connect.ts`, `onNodeDragStop` and `onNodeClick` all have to tell them
 * apart with a test that cannot be fooled by a collision.
 */
export const BOARD_NODE_PREFIX = "board:";

export const boardNodeId = (id: string): string => `${BOARD_NODE_PREFIX}${id}`;

export const isBoardNodeId = (nodeId: string): boolean => nodeId.startsWith(BOARD_NODE_PREFIX);

/** The board's own uuid, or `null` when the id is not a board node id. */
export const boardIdFromNodeId = (nodeId: string): string | null =>
  isBoardNodeId(nodeId) ? nodeId.slice(BOARD_NODE_PREFIX.length) : null;

/** Handle ids on `TagNode`. `"in"` is the target handle `CloudNode` already renders. */
export const TAG_SOURCE_HANDLE = "tag-out";
export const CLOUD_TARGET_HANDLE = "in";
export const CLOUD_SOURCE_HANDLE = "out";
/** The two extra rim handles, so a wire can leave or arrive by any side. */
export const NODE_TOP_HANDLE = "top";
export const NODE_BOTTOM_HANDLE = "bottom";

/**
 * The four rim handles every cloud and board card renders, in DOM order.
 *
 * Projects and boards can be linked from all sides. Before this a cloud had a
 * dot on its left and right rim and a board on its top and bottom, so wiring a board to a cloud
 * that sat *beside* it meant pulling the line out of the card's underside and around. Now the
 * four sides carry a grab point each, on both node families, with the same ids — the canvas runs
 * `connectionMode="loose"`, so the `source`/`target` type of a handle is only a default direction,
 * and a drag may start or end on any of them.
 *
 * The ids still matter for one thing: React Flow refuses to draw an edge whose handle id it
 * cannot find, so every derived edge keeps naming `out` → `in`. Where the line *actually* meets
 * the node is decided per frame by `EditableEdge` (`floating-anchor.ts`), which ignores those
 * handles' positions and anchors the line on the side facing the other node.
 */
export const NODE_RIM_HANDLES: readonly {
  readonly id: string;
  readonly type: HandleType;
  readonly position: Position;
}[] = [
  { id: CLOUD_TARGET_HANDLE, type: "target", position: Position.Left },
  { id: NODE_TOP_HANDLE, type: "source", position: Position.Top },
  { id: CLOUD_SOURCE_HANDLE, type: "source", position: Position.Right },
  { id: NODE_BOTTOM_HANDLE, type: "target", position: Position.Bottom },
];

/**
 * The full-size invisible target handle every cloud and board card renders on top of
 * itself (`CloudNode.tsx`, `BoardNode.tsx`, `.cloud__drop` / `.board-node__drop` in
 * `canvas.css`).
 *
 * React Flow resolves the end of a drag by *distance to a handle centre* and, when the pointer
 * is over a handle, by that handle. A 9 px dot on the rim meant a drop on the middle of a cloud
 * was resolved by distance alone, and at a zoomed-out fit view the nearest centre was often the
 * *neighbour's*. A handle the size of the node puts its centre at the node's centre and its box
 * under the pointer, so "dropped on this node" wins over "near that one".
 *
 * It is never used for *rendering*: every derived edge names `in`/`out` explicitly, so the wire
 * still leaves the right edge and arrives at the left one.
 */
export const NODE_DROP_HANDLE = "drop";
/**
 * Handle ids on `BoardNode`. Deliberately the *same ids* `CloudNode` uses: a
 * board card is a real connection endpoint, the canvas runs `connectionMode="loose"`, and in loose
 * mode React Flow resolves a handle by id across both lists — giving a board the cloud's naming
 * keeps "the board end of a wire" indistinguishable from "the project end" everywhere downstream.
 * A card renders the same four rim handles as a cloud (`NODE_RIM_HANDLES`).
 */
export const BOARD_SOURCE_HANDLE = CLOUD_SOURCE_HANDLE;
export const BOARD_TARGET_HANDLE = CLOUD_TARGET_HANDLE;

/**
 * Applied to any node the active tag filter does not cover. The opacity itself lives in
 * `canvas.css`, so a re-render never has to touch an inline style.
 */
export const CANVAS_DIM_CLASS = "torrelume-node--dim";

/**
 * Applied to any cloud or board card whose `status` is `paused`. The node keeps every
 * interaction it had (it is still selectable, draggable and connectable — a paused project is
 * *quiet*, not gone); `canvas.css` drops it to 0.4 and silences its pulse.
 *
 * When a node is both paused and outside the active filter the two classes meet, and the rule in
 * `canvas.css` resolves that explicitly to the lower of the two opacities rather than letting
 * source order decide.
 */
export const CANVAS_PAUSED_CLASS = "torrelume-node--paused";

/** The one `status` value that dims a node. `active` paints normally; `archived` is off-canvas. */
export const PAUSED_STATUS = "paused";

/* -------------------------------------------------------------------------- */
/* The manual size override (docs/01 §9.11, docs/03 §3)              */
/* -------------------------------------------------------------------------- */

/**
 * The range `<NodeResizer>` enforces in the browser and the `check` constraints in
 * `20260917000025_node_style.sql` enforce in Postgres. One pair of constants per side so the two
 * can never drift — the same contract `REGION_MIN_SIDE` already has for regions.
 *
 * A cloud is square (`keepAspectRatio`), so it has one range; a board card is a title over a
 * group and may legitimately be wide and short, so it has two.
 */
export const PROJECT_NODE_MIN_SIZE = 120;
export const PROJECT_NODE_MAX_SIZE = 640;
export const BOARD_NODE_MIN_WIDTH = 160;
export const BOARD_NODE_MAX_WIDTH = 800;
export const BOARD_NODE_MIN_HEIGHT = 100;
export const BOARD_NODE_MAX_HEIGHT = 600;

/** `check (cover_opacity between 0.10 and 1.00)` / the same on `boards.image_opacity`. */
export const NODE_COVER_OPACITY_MIN = 0.1;
export const NODE_COVER_OPACITY_MAX = 1;
/** The column default: bright enough to read as texture, dim enough to keep the title first. */
export const NODE_COVER_OPACITY_DEFAULT = 0.35;

const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

/**
 * A size the user is dragging but the server has not confirmed yet — the size counterpart of
 * `PendingPositions`, keyed by *project* id. A cloud is square, so one number is the whole
 * override.
 */
export type PendingSizes = ReadonlyMap<string, number>;

export type NodeSize = { readonly width: number; readonly height: number };

/** The board counterpart, keyed by *board* id: two numbers, because a card is not square. */
export type PendingNodeSizes = ReadonlyMap<string, NodeSize>;

/**
 * The size a cloud actually renders at.
 *
 * Automatic by default — docs/03 §3 derives it from the open-task count, which is the whole
 * reason a busy project *looks* busy. `node_size` is the owner overruling that for one project,
 * and `pending` is the same override a corner drag has not yet had confirmed. Whatever the
 * source, it is clamped: a row written before the check constraint (or by a future importer)
 * can never produce a node too small to click.
 */
export function projectNodeSize(
  project: Pick<ProjectRow, "id" | "node_size">,
  autoSize: number,
  pending?: PendingSizes,
): number {
  const override = pending?.get(project.id) ?? project.node_size ?? null;
  if (override === null) return autoSize;
  return clamp(override, PROJECT_NODE_MIN_SIZE, PROJECT_NODE_MAX_SIZE);
}

/** The board counterpart of `projectNodeSize`; the default is the 240×140 card. */
export function boardNodeSize(
  board: Pick<BoardRow, "id" | "node_width" | "node_height">,
  pending?: PendingNodeSizes,
): NodeSize {
  const override = pending?.get(board.id);
  const width = override?.width ?? board.node_width ?? BOARD_NODE_WIDTH;
  const height = override?.height ?? board.node_height ?? BOARD_NODE_HEIGHT;
  return {
    width: clamp(width, BOARD_NODE_MIN_WIDTH, BOARD_NODE_MAX_WIDTH),
    height: clamp(height, BOARD_NODE_MIN_HEIGHT, BOARD_NODE_MAX_HEIGHT),
  };
}

/** Clamp whatever the row holds into the range the slider and the check constraint agree on. */
const coverOpacity = (value: number | null | undefined): number =>
  value === null || value === undefined
    ? NODE_COVER_OPACITY_DEFAULT
    : clamp(value, NODE_COVER_OPACITY_MIN, NODE_COVER_OPACITY_MAX);

/** `"a b"`, `"a"` or nothing at all — React Flow treats an empty `className` as a change. */
const classNameProp = (...parts: readonly (string | null)[]): { className?: string } => {
  const present = parts.filter((part): part is string => part !== null);
  return present.length === 0 ? {} : { className: present.join(" ") };
};

/* -------------------------------------------------------------------------- */
/* Nodes                                                                       */
/* -------------------------------------------------------------------------- */

const EMPTY_STATS = (projectId: string): ProjectStats => ({
  project_id: projectId,
  pending_count: 0,
  hitl_count: 0,
  ai_working_count: 0,
  highest_priority: null,
  nearest_deadline: null,
  done_count: 0,
  archived_count: 0,
});

/** What a screen reader calls each kind of node; React Flow says "node" for all, in English. */
const spoken = (kind: string) => ({ "aria-roledescription": kind });
const SPOKEN = {
  cloud: spoken(tr("Project")),
  tag: spoken(tr("Tag")),
  board: spoken(tr("Board")),
  region: spoken(tr("Region")),
} as const;
const SPOKEN_EDGE = spoken(tr("Connection"));

/** Names the edges by what they join; React Flow would read out the two ids. */
export function nameEdges(edges: readonly Edge[], names: ReadonlyMap<string, string>): Edge[] {
  return edges.map((edge) => ({
    ...edge,
    ariaLabel: tr("Connection from {a} to {b}", {
      a: names.get(edge.source) ?? tr("something hidden"),
      b: names.get(edge.target) ?? tr("something hidden"),
    }),
    domAttributes: SPOKEN_EDGE,
  }));
}

/**
 * One `cloud` node per project.
 *
 * `pending` holds positions the user has dragged but the server has not confirmed yet; they
 * win over `position_x/position_y` so a drag never snaps back while the write is in flight.
 * Nodes are never deletable — a project is archived from its panel, not with the Delete key.
 */
export function toFlowNodes(
  projects: readonly ProjectRow[],
  stats: GraphSnapshot["stats"],
  pending: PendingPositions = new Map(),
  options: {
    readonly dimmedIds?: ReadonlySet<string>;
    /** `GraphSnapshot.coverUrls` — signed cover-thumb URLs by project id. */
    readonly coverUrls?: CoverUrlsById;
    /**
     * Sizes dragged on a corner but not yet confirmed, the size counterpart of
     * `pending`. They win over `node_size` for exactly the same reason a pending position wins
     * over `position_x`: a resize must not snap back while the write is in flight.
     */
    readonly pendingSizes?: PendingSizes;
    /** Projects whose tasks the reader may not see: the cloud says no figure, instead of zero. */
    readonly workClosed?: (projectId: string) => boolean;
  } = {},
): CloudNodeType[] {
  const { dimmedIds, coverUrls, pendingSizes, workClosed } = options;

  return projects.map((project) => {
    const override = pending.get(project.id);
    const projectStats = stats[project.id] ?? EMPTY_STATS(project.id);
    // Declaring the size up front (docs/03 §3 derives it from `pending_count` anyway) means
    // React Flow never has to measure a cloud, which is what makes `onlyRenderVisibleElements`
    // correct from the very first frame. A stored `node_size` — or a corner drag
    // still in flight — overrules the derived one, and everything downstream (the four rim
    // handles, `floating-anchor.ts`, the minimap) reads the declared size, so they all follow.
    const { size } = cloudStyle(projectStats);

    const declared = projectNodeSize(project, size, pendingSizes);

    return {
      id: project.id,
      type: "cloud",
      domAttributes: SPOKEN.cloud,
      // React Flow renders the wrapper as `role="group"`; without a name it is silent.
      ariaLabel: workClosed?.(project.id)
        ? tr("{name}: you do not have access to its tasks", { name: project.name })
        : tr(
            projectStats.pending_count === 1
              ? "{name}: 1 pending task, {hitl_count} waiting for a reply"
              : "{name}: {pending_count} pending tasks, {hitl_count} waiting for a reply",
            {
              name: project.name,
              pending_count: projectStats.pending_count,
              hitl_count: projectStats.hitl_count,
            },
          ),
      position: override ?? { x: project.position_x, y: project.position_y },
      width: declared,
      height: declared,
      data: {
        name: project.name,
        summary: project.summary,
        stats: projectStats,
        coverThumbUrl: coverUrls?.[project.id] ?? null,
        coverOpacity: coverOpacity(project.cover_opacity),
      },
      // A project is archived from its panel, never removed with the Delete key.
      deletable: false,
      // A cloud the active tag does not cover dims to 0.55 (`canvas.css`).
      // A paused one dims to 0.4 and stops pulsing, whatever the filter says.
      ...classNameProp(
        dimmedIds?.has(project.id) === true ? CANVAS_DIM_CLASS : null,
        project.status === PAUSED_STATUS ? CANVAS_PAUSED_CLASS : null,
      ),
    };
  });
}

/**
 * Drop size overrides the server has caught up with — `prunePending` for `node_size`.
 *
 * `null` is a value here, not an absence: "reset to automatic" is written as `node_size = null`,
 * so an override of `null` retires when the row says `null` too.
 */
export function pruneSizePending(
  pending: PendingSizes,
  projects: readonly ProjectRow[],
): PendingSizes {
  if (pending.size === 0) return pending;

  const next = new Map(pending);
  let changed = false;
  for (const project of projects) {
    const override = next.get(project.id);
    if (override === undefined) continue;
    if (project.node_size === override) {
      next.delete(project.id);
      changed = true;
    }
  }
  return changed ? next : pending;
}

/* -------------------------------------------------------------------------- */
/* Tag nodes                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * How far above the centroid of its projects an unplaced tag floats, so a tag linked to a
 * single project does not land on top of that cloud.
 */
export const TAG_CENTROID_OFFSET_Y = -120;

/**
 * Where a tag node sits when `tags.position` has never been written (`tagPosition` reports the
 * `{"x":0,"y":0}` column default as "unplaced"): the centroid of the projects it links, lifted
 * clear of them. With no linked project there is nothing to be near, so it lands on the origin
 * and the user drags it once.
 */
function centroidOf(
  tagId: string,
  projectTags: readonly ProjectTagRow[],
  projectById: ReadonlyMap<string, ProjectRow>,
): { x: number; y: number } {
  let count = 0;
  let x = 0;
  let y = 0;

  for (const link of projectTags) {
    if (link.tag_id !== tagId) continue;
    const project = projectById.get(link.project_id);
    if (project === undefined) continue;
    count += 1;
    x += project.position_x;
    y += project.position_y;
  }

  if (count === 0) return { x: 0, y: 0 };
  return { x: x / count, y: y / count + TAG_CENTROID_OFFSET_Y };
}

/**
 * One `tag` node per tag — including a tag no project wears, because a tag is a node in its
 * own right (ADR-0008 §2), not a decoration on a cloud.
 *
 * Tag nodes are never connectable (a wire between a tag and a cloud is `project_tags`, which
 * is written from the picker, not dragged) and never deletable with the Delete key.
 */
export function toTagNodes(
  tags: readonly TagRow[],
  projectTags: readonly ProjectTagRow[],
  projects: readonly ProjectRow[],
  pending: PendingPositions = new Map(),
  options: { readonly activeSlug?: string | null } = {},
): TagNodeType[] {
  const activeSlug = options.activeSlug ?? null;
  const projectById = new Map(projects.map((project) => [project.id, project]));

  const counts = new Map<string, number>();
  for (const link of projectTags) {
    if (!projectById.has(link.project_id)) continue;
    counts.set(link.tag_id, (counts.get(link.tag_id) ?? 0) + 1);
  }

  return tags.map((tag) => {
    const active = activeSlug !== null && tag.slug === activeSlug;
    const override = pending.get(tag.id);
    const stored = tagPosition(tag);

    return {
      id: tagNodeId(tag.id),
      type: "tag",
      domAttributes: SPOKEN.tag,
      ariaLabel: tr("Tag {name}", { name: tag.name }),
      position: override ?? stored ?? centroidOf(tag.id, projectTags, projectById),
      data: {
        tagId: tag.id,
        name: tag.name,
        slug: tag.slug,
        colour: tag.colour,
        projectCount: counts.get(tag.id) ?? 0,
        active,
      },
      deletable: false,
      connectable: false,
      ...(activeSlug !== null && !active ? { className: CANVAS_DIM_CLASS } : {}),
    } satisfies TagNodeType;
  });
}

/** Drop tag overrides the server has caught up with — `prunePending` for tag nodes. */
export function pruneTagPending(
  pending: PendingPositions,
  tags: readonly TagRow[],
): PendingPositions {
  if (pending.size === 0) return pending;

  const next = new Map(pending);
  let changed = false;
  for (const tag of tags) {
    const override = next.get(tag.id);
    if (override === undefined) continue;
    const stored = tagPosition(tag);
    if (stored !== null && stored.x === override.x && stored.y === override.y) {
      next.delete(tag.id);
      changed = true;
    }
  }
  return changed ? next : pending;
}

/* -------------------------------------------------------------------------- */
/* Board nodes                                                                 */
/* -------------------------------------------------------------------------- */

/** docs/03 §3 vocabulary: a card, not a cloud. Declared so React Flow never measures one. */
export const BOARD_NODE_WIDTH = 240;
export const BOARD_NODE_HEIGHT = 140;

/**
 * How far *above* the centroid of its members an unplaced board floats. A board is a title over
 * a group, so it sits clear of the clouds it names rather than inside them; the offset is larger
 * than a tag's because the card is 140 px tall and a tag pill is 32.
 */
export const BOARD_CENTROID_OFFSET_Y = -220;

/**
 * Where a board node sits when `boards.position` is null ("never placed", docs/01 §9.7): the
 * centroid of its member projects, lifted above them. With no member there is nothing to be
 * near, so it lands on the origin and the user drags it once.
 */
function boardCentroid(
  id: string,
  boardProjects: readonly BoardProjectRow[],
  projectById: ReadonlyMap<string, ProjectRow>,
): { x: number; y: number } {
  let count = 0;
  let x = 0;
  let y = 0;

  for (const link of boardProjects) {
    if (link.board_id !== id) continue;
    const project = projectById.get(link.project_id);
    if (project === undefined) continue;
    count += 1;
    x += project.position_x;
    y += project.position_y;
  }

  if (count === 0) return { x: 0, y: 0 };
  return { x: x / count, y: y / count + BOARD_CENTROID_OFFSET_Y };
}

/**
 * One `board` node per board — including a board that groups nothing, because a board is a
 * title card the owner placed, not a decoration on a cloud.
 *
 * Board nodes are **connectable**: dragging a wire from a board card to a cloud is how
 * a project joins the group (`addProjectToBoard`, `connect.ts`), the dialog and the picker being
 * the list-shaped way of saying the same thing. They stay un-deletable with the Delete key — a
 * board is deleted from its dialog, behind a confirmation — and only the *edge* is cuttable.
 */
export function toBoardNodes(
  boards: readonly BoardRow[],
  boardProjects: readonly BoardProjectRow[],
  projects: readonly ProjectRow[],
  pending: PendingPositions = new Map(),
  options: {
    readonly activeSlug?: string | null;
    /** `GraphSnapshot.boardImageUrls` — signed image-thumb URLs by board id. */
    readonly imageUrls?: BoardImageUrlsById;
    /** True while *another* group (or a tag) has focus, so this board dims with everything else. */
    readonly dimmed?: boolean;
    /** Card sizes dragged on a corner but not yet confirmed, keyed by board id. */
    readonly pendingSizes?: PendingNodeSizes;
  } = {},
): BoardNodeType[] {
  const activeSlug = options.activeSlug ?? null;
  const projectById = new Map(projects.map((project) => [project.id, project]));

  const counts = new Map<string, number>();
  for (const link of boardProjects) {
    if (!projectById.has(link.project_id)) continue;
    counts.set(link.board_id, (counts.get(link.board_id) ?? 0) + 1);
  }

  return boards.map((board) => {
    const active = activeSlug !== null && board.slug === activeSlug;
    const override = pending.get(board.id);
    const stored = boardPosition(board);
    // A board dims when some *other* group is in focus, or when a tag filter is on and this
    // board is not part of it — both are reported by the caller through `dimmed`.
    const dim = activeSlug === null ? options.dimmed === true : !active;
    const size = boardNodeSize(board, options.pendingSizes);

    return {
      id: boardNodeId(board.id),
      type: "board",
      domAttributes: SPOKEN.board,
      ariaLabel: tr("Board {title}", { title: board.title }),
      position: override ?? stored ?? boardCentroid(board.id, boardProjects, projectById),
      width: size.width,
      height: size.height,
      data: {
        boardId: board.id,
        title: board.title,
        slug: board.slug,
        colour: board.colour,
        projectCount: counts.get(board.id) ?? 0,
        imageUrl: options.imageUrls?.[board.id] ?? null,
        active,
        imageOpacity: coverOpacity(board.image_opacity),
      },
      deletable: false,
      connectable: true,
      ...classNameProp(
        dim ? CANVAS_DIM_CLASS : null,
        board.status === PAUSED_STATUS ? CANVAS_PAUSED_CLASS : null,
      ),
    } satisfies BoardNodeType;
  });
}

/** Drop card-size overrides the server has caught up with — `pruneSizePending` for boards. */
export function pruneBoardSizePending(
  pending: PendingNodeSizes,
  boards: readonly BoardRow[],
): PendingNodeSizes {
  if (pending.size === 0) return pending;

  const next = new Map(pending);
  let changed = false;
  for (const board of boards) {
    const override = next.get(board.id);
    if (override === undefined) continue;
    if (board.node_width === override.width && board.node_height === override.height) {
      next.delete(board.id);
      changed = true;
    }
  }
  return changed ? next : pending;
}

/** Drop board overrides the server has caught up with — `prunePending` for board nodes. */
export function pruneBoardPending(
  pending: PendingPositions,
  boards: readonly BoardRow[],
): PendingPositions {
  if (pending.size === 0) return pending;

  const next = new Map(pending);
  let changed = false;
  for (const board of boards) {
    const override = next.get(board.id);
    if (override === undefined) continue;
    const stored = boardPosition(board);
    if (stored !== null && stored.x === override.x && stored.y === override.y) {
      next.delete(board.id);
      changed = true;
    }
  }
  return changed ? next : pending;
}

/* -------------------------------------------------------------------------- */
/* Region nodes                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Region node ids are namespaced for the same reason tag and board ids are: every id on this
 * canvas is a uuid, and `connect.ts`, `onNodeDragStop`, `onNodeClick` and `onNodesDelete` all
 * have to tell a region from a cloud with a test that cannot be fooled by a collision.
 */
export const REGION_NODE_PREFIX = "region:";

export const regionNodeId = (id: string): string => `${REGION_NODE_PREFIX}${id}`;

export const isRegionNodeId = (nodeId: string): boolean => nodeId.startsWith(REGION_NODE_PREFIX);

/** The region's own uuid, or `null` when the id is not a region node id. */
export const regionIdFromNodeId = (nodeId: string): string | null =>
  isRegionNodeId(nodeId) ? nodeId.slice(REGION_NODE_PREFIX.length) : null;

/**
 * The React Flow z-index every region is pinned to.
 *
 * Negative, so a region sits behind every cloud, tag pill, board card and edge without any of
 * them having to opt in. It is set **twice** — as `node.zIndex` and inside `node.style` — because
 * the canvas runs `elevateNodesOnSelect`, which adds 1000 to the computed z of a selected node;
 * React Flow spreads `node.style` *after* its own `zIndex`, so the inline value is what actually
 * paints, and a selected region stays behind the graph instead of jumping in front of it.
 */
export const REGION_NODE_Z_INDEX = -1;

/**
 * The floor `<NodeResizer>` enforces in the browser and `check (width >= 120)` enforces in
 * Postgres (docs/01 §9.9). One constant so the two can never drift.
 */
export const REGION_MIN_SIDE = 120;

/** A region's geometry: `pending` for regions is four numbers, not two. */
export type RegionBounds = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type PendingBounds = ReadonlyMap<string, RegionBounds>;

/**
 * An edit `RegionDialog` is previewing but the server has not echoed back yet, the
 * exact counterpart of `EdgeOverride`. The node array is fully derived from the snapshot on every
 * render, so a live preview cannot live in React Flow's own node state.
 *
 * Geometry is deliberately *not* here: a drag or a resize is previewed through `PendingBounds`,
 * which already retires itself against the row.
 */
export type RegionOverride = {
  readonly title?: string;
  readonly colour?: string;
  readonly opacity?: number;
  readonly z_index?: number;
};

export type RegionOverrides = ReadonlyMap<string, RegionOverride>;

/**
 * One `region` node per region, in paint order.
 *
 * Regions are sorted by `z_index` (then `created_at`, then `id` — `sortRegions`) rather than
 * given different React Flow z-indices: they all share `REGION_NODE_Z_INDEX`, so DOM order is
 * what decides which of two overlapping boxes is on top, and DOM order is this array's order.
 *
 * They are **never** dimmed. A tag filter or a board focus dims the *graph* so the group in
 * question stands out; dimming the backdrop as well would fade the very thing that says where
 * the group lives, and two overlapping dims leave nothing legible (`CANVAS_DIM_CLASS`).
 *
 * `connectable: false` — a region is not an endpoint (`connect.ts` refuses one anyway) — and
 * `deletable: true`, because Delete on a selected region is how it is removed. Selecting one is
 * only possible through its title chip or its border (`canvas.css` makes the fill inert), so a
 * Delete keypress can never take a region the user did not deliberately pick.
 */
export function toRegionNodes(
  regions: readonly RegionRow[],
  pending: PendingBounds = new Map(),
  options: {
    readonly overrides?: RegionOverrides;
    /** Regions cut on screen whose `deleteRegion` is still in flight. */
    readonly removedIds?: ReadonlySet<string>;
  } = {},
): RegionNodeType[] {
  const { overrides, removedIds } = options;

  return sortRegions(regions)
    .filter((region) => removedIds === undefined || !removedIds.has(region.id))
    .map((region) => {
      const bounds = pending.get(region.id);
      const override = overrides?.get(region.id);

      return {
        id: regionNodeId(region.id),
        type: "region",
        domAttributes: SPOKEN.region,
        ariaLabel: tr("Region {value}", {
          value: (override?.title ?? region.title) || tr("untitled"),
        }),
        position: { x: bounds?.x ?? region.x, y: bounds?.y ?? region.y },
        width: bounds?.width ?? region.width,
        height: bounds?.height ?? region.height,
        zIndex: REGION_NODE_Z_INDEX,
        // Both of these have to be *inline*: React Flow writes `zIndex` and `pointer-events` on
        // the node wrapper itself and spreads `node.style` afterwards, so this is the only layer
        // that can outrank it without `!important`. `zIndex` survives `elevateNodesOnSelect`
        // (see the constant); `pointerEvents: "none"` is what lets a click land on the cloud
        // *inside* a region instead of on the region — `canvas.css` opts the 12 px edge strips,
        // the title chip and the resize handles back in.
        style: { zIndex: REGION_NODE_Z_INDEX, pointerEvents: "none" },
        data: {
          regionId: region.id,
          title: override?.title ?? region.title,
          colour: override?.colour ?? region.colour,
          opacity: override?.opacity ?? region.opacity,
        },
        deletable: true,
        connectable: false,
        selectable: true,
      } satisfies RegionNodeType;
    });
}

/** Drop bounds the server has caught up with — `prunePending` for regions, all four numbers. */
export function pruneRegionPending(
  pending: PendingBounds,
  regions: readonly RegionRow[],
): PendingBounds {
  if (pending.size === 0) return pending;

  const next = new Map(pending);
  let changed = false;
  for (const region of regions) {
    const bounds = next.get(region.id);
    if (bounds === undefined) continue;
    if (
      bounds.x === region.x &&
      bounds.y === region.y &&
      bounds.width === region.width &&
      bounds.height === region.height
    ) {
      next.delete(region.id);
      changed = true;
    }
  }
  return changed ? next : pending;
}

/**
 * Drop the previews the server has caught up with — `pruneEdgeOverrides` for regions.
 *
 * An override still in the map after its `UPDATE` has landed would pin the box to a stale tint
 * forever and quietly overrule an edit made in another tab. An override whose row has gone away
 * is dropped too: there is no longer a region to preview.
 */
export function pruneRegionOverrides(
  overrides: RegionOverrides,
  regions: readonly RegionRow[],
): RegionOverrides {
  if (overrides.size === 0) return overrides;

  const byId = new Map(regions.map((region) => [region.id, region]));
  const next = new Map(overrides);
  let changed = false;

  for (const [id, override] of overrides) {
    const row = byId.get(id);
    if (
      row === undefined ||
      ((override.title === undefined || override.title === row.title) &&
        (override.colour === undefined || override.colour === row.colour) &&
        (override.opacity === undefined || override.opacity === row.opacity) &&
        (override.z_index === undefined || override.z_index === row.z_index))
    ) {
      next.delete(id);
      changed = true;
    }
  }

  return changed ? next : overrides;
}

const sameCloudData = (a: CloudNodeData, b: CloudNodeData): boolean =>
  a.name === b.name &&
  a.summary === b.summary &&
  a.stats === b.stats &&
  a.coverThumbUrl === b.coverThumbUrl &&
  a.coverOpacity === b.coverOpacity;

const sameTagData = (a: TagNodeData, b: TagNodeData): boolean =>
  a.name === b.name &&
  a.slug === b.slug &&
  a.colour === b.colour &&
  a.projectCount === b.projectCount &&
  a.active === b.active;

const sameBoardData = (a: BoardNodeData, b: BoardNodeData): boolean =>
  a.title === b.title &&
  a.slug === b.slug &&
  a.colour === b.colour &&
  a.projectCount === b.projectCount &&
  a.imageUrl === b.imageUrl &&
  a.active === b.active &&
  a.imageOpacity === b.imageOpacity;

const sameRegionData = (a: RegionNodeData, b: RegionNodeData): boolean =>
  a.title === b.title && a.colour === b.colour && a.opacity === b.opacity;

const sameData = (a: CanvasNodeType, b: CanvasNodeType): boolean => {
  if (a.type !== b.type) return false;
  if (a.type === "tag") return sameTagData(a.data, (b as TagNodeType).data);
  if (a.type === "board") return sameBoardData(a.data, (b as BoardNodeType).data);
  if (a.type === "region") return sameRegionData(a.data, (b as RegionNodeType).data);
  return sameCloudData(a.data, (b as CloudNodeType).data);
};

/**
 * Fold a freshly derived node list into the one React Flow currently owns.
 *
 * React Flow keeps live state on each node (`selected`, `measured`, `dragging`), so a naive
 * "replace the array" would drop the selection and re-measure every cloud on every Realtime
 * event. This keeps that state and only swaps what the snapshot actually changed:
 *
 * - a node being dragged keeps its live position, whatever the server says;
 * - a node whose `data` is unchanged keeps its exact object identity, so `memo(CloudNode)`
 *   skips the re-render entirely;
 * - a node whose declared size changed takes the new one (a region is *resized*, and
 *   width/height are the only thing a pure resize touches);
 * - if nothing at all changed the *same array* comes back, so React bails out of the update.
 */
export function mergeNodes<T extends CanvasNodeType>(
  current: readonly T[],
  next: readonly T[],
): T[] {
  const byId = new Map(current.map((node) => [node.id, node]));
  let changed = current.length !== next.length;

  const merged = next.map((node, index) => {
    const existing = byId.get(node.id);
    if (existing === undefined) {
      changed = true;
      return node;
    }

    const position = existing.dragging === true ? existing.position : node.position;
    const positionMoved = position.x !== existing.position.x || position.y !== existing.position.y;
    const dataChanged = !sameData(existing, node);
    // The tag filter dims nodes through `className`, so it has to survive the fold.
    const classChanged = existing.className !== node.className;
    // A region resized in another tab changes nothing *but* its declared size.
    const sizeChanged = existing.width !== node.width || existing.height !== node.height;

    if (!positionMoved && !dataChanged && !classChanged && !sizeChanged) {
      if (current[index]?.id !== node.id) changed = true;
      return existing;
    }

    changed = true;
    return {
      ...existing,
      position,
      width: node.width,
      height: node.height,
      className: node.className,
      // The accessible name derives from `data`, so it must follow a rename too.
      ariaLabel: node.ariaLabel,
      data: dataChanged ? node.data : existing.data,
    } as T;
  });

  return changed ? merged : (current as T[]);
}

/**
 * Drop overrides the server has caught up with. Compared exactly: both sides are the same
 * `double precision` round-trip, and a stale override would otherwise pin the node forever.
 */
export function prunePending(
  pending: PendingPositions,
  projects: readonly ProjectRow[],
): PendingPositions {
  if (pending.size === 0) return pending;

  const next = new Map(pending);
  let changed = false;
  for (const project of projects) {
    const override = next.get(project.id);
    if (override === undefined) continue;
    if (override.x === project.position_x && override.y === project.position_y) {
      next.delete(project.id);
      changed = true;
    }
  }
  return changed ? next : pending;
}

/* -------------------------------------------------------------------------- */
/* Edges                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Every editable line renders through `EditableEdge` (`./EditableEdge.tsx`): the built-in edge
 * draws neither the ✎ affordance nor a label both families share. The id lives here, not there,
 * so `EditableEdge` may import from this module without a cycle.
 */
export const EDITABLE_EDGE_TYPE = "editable";

export const EDGE_SELECTED_STROKE = COLOR.teal;

/**
 * How much wider a line gets while it is selected. Applied to *both* families, which is
 * exactly the +0.5 the two hard-coded numbers used to encode (1.5 → 2 for a project edge, 2 → 2.5
 * for a board spoke), so an unstyled canvas still highlights identically.
 */
const SELECTED_WIDTH_BONUS = 0.5;

/**
 * An edit the owner has made in `EdgeEditor` but the server has not echoed back yet.
 *
 * The edge array is fully derived from the snapshot on every render (that is what lets Realtime
 * repaint the canvas), so a live preview cannot live in React Flow's own edge state: it lives
 * here, keyed by edge id, and is retired the moment the `UPDATE` lands. Every field is optional
 * for the same reason the action takes a patch — the editor previews what it touched.
 */
export type EdgeOverride = {
  readonly kind?: EdgeKind;
  readonly label?: string | null;
  readonly style?: EdgeStyle;
};

export type EdgeOverrides = ReadonlyMap<string, EdgeOverride>;

/**
 * The text a line carries, or nothing at all.
 *
 * Both families go through this one helper so a board spoke and a project edge are named in the
 * same voice: `EditableEdge` draws the chip (mono, muted, glass — docs/03 §5) in HTML through
 * `EdgeLabelRenderer`, which is what lets the two share a stylesheet rule instead of two SVG
 * `<text>` styles that would have to be kept in step by hand.
 */
function labelProps(text: string | null): Partial<Edge> {
  return text === null ? {} : { label: text };
}

/**
 * docs/03 §3 (`depends_on` dashed Teal-dim with arrow · `blocks` solid Terracotta ·
 * `relates_to` faint white), now expressed as `kind default + style override`
 * (`./edge-style.ts`). With no override anywhere the painting is byte-for-byte the default of docs/03.
 */
export function toFlowEdges(
  rows: readonly ProjectEdgeRow[],
  options: {
    readonly selectedIds?: ReadonlySet<string>;
    readonly removedIds?: ReadonlySet<string>;
    /** Unsaved edits, previewed until the Realtime `UPDATE` catches up. */
    readonly overrides?: EdgeOverrides;
  } = {},
): Edge[] {
  const { selectedIds, removedIds, overrides } = options;

  return rows
    .filter((row) => removedIds === undefined || !removedIds.has(row.id))
    .map((row) => {
      const override = overrides?.get(row.id);
      const kind = override?.kind ?? row.kind;
      const style = override?.style ?? readEdgeStyle(row.style);
      const paint = resolveEdgeStyle(kind, style);
      const selected = selectedIds?.has(row.id) === true;
      const stroke = selected ? EDGE_SELECTED_STROKE : paint.stroke;
      const label = edgeLabelText(
        override?.label !== undefined ? override.label : row.label,
        style,
      );

      return {
        id: row.id,
        source: row.source_id,
        target: row.target_id,
        // Named rather than left to React Flow's "first handle of that type": a
        // cloud has two target handles (`in` and the full-size `drop`), and the drop handle is
        // a hit box, never an anchor. These ids only keep React Flow willing to
        // draw the edge — `EditableEdge` anchors the line on the side facing the other node.
        sourceHandle: CLOUD_SOURCE_HANDLE,
        targetHandle: CLOUD_TARGET_HANDLE,
        // The built-in `default` edge is the smooth bezier; `editable` is that same bezier plus
        // the label and the ✎ affordance of the edge editor (`EditableEdge.tsx`).
        type: EDITABLE_EDGE_TYPE,
        selected,
        ...labelProps(label),
        style: {
          stroke,
          strokeWidth: selected ? paint.width + SELECTED_WIDTH_BONUS : paint.width,
          strokeOpacity: selected ? 0.95 : paint.opacity,
          ...(paint.dasharray === undefined ? {} : { strokeDasharray: paint.dasharray }),
        },
        ...(kind === "depends_on"
          ? {
              markerEnd: {
                type: MarkerType.ArrowClosed,
                width: 14,
                height: 14,
                color: stroke,
              },
            }
          : {}),
        data: { kind, family: "project" },
      } satisfies Edge;
    });
}

/* -------------------------------------------------------------------------- */
/* Tag edges                                                                   */
/* -------------------------------------------------------------------------- */

export const TAG_EDGE_PREFIX = "tagedge:";

export const isTagEdgeId = (edgeId: string): boolean => edgeId.startsWith(TAG_EDGE_PREFIX);

/** Faint enough to read as an annotation over the graph rather than a dependency. */
const TAG_EDGE_OPACITY = 0.16;
const TAG_EDGE_ACTIVE_OPACITY = 0.5;

/**
 * One faint dashed edge per `project_tags` row.
 *
 * These are *derived*, never persisted: `project_edges` is the only edge table (docs/01 §3),
 * and a tag link is not a project dependency. They are therefore neither selectable nor
 * deletable — pressing Delete with a tag edge under the cursor must not try to cut it, and
 * `interactionWidth: 0` keeps them from stealing a click meant for the pane.
 */
export function toTagEdges(
  tags: readonly TagRow[],
  projectTags: readonly ProjectTagRow[],
  options: { readonly activeSlug?: string | null } = {},
): Edge[] {
  const activeSlug = options.activeSlug ?? null;
  const byId = new Map(tags.map((tag) => [tag.id, tag]));

  return projectTags.flatMap((link) => {
    const tag = byId.get(link.tag_id);
    if (tag === undefined) return [];

    const active = activeSlug !== null && tag.slug === activeSlug;

    return [
      {
        id: `${TAG_EDGE_PREFIX}${link.tag_id}:${link.project_id}`,
        source: tagNodeId(link.tag_id),
        target: link.project_id,
        sourceHandle: TAG_SOURCE_HANDLE,
        targetHandle: CLOUD_TARGET_HANDLE,
        type: "default",
        selectable: false,
        deletable: false,
        focusable: false,
        interactionWidth: 0,
        style: {
          stroke: TAG_SWATCH[tagColour(tag.colour)],
          strokeWidth: 1,
          strokeDasharray: "2 6",
          strokeOpacity: active ? TAG_EDGE_ACTIVE_OPACITY : TAG_EDGE_OPACITY,
        },
        data: { kind: "tag" },
      } satisfies Edge,
    ];
  });
}

/* -------------------------------------------------------------------------- */
/* Board edges                                                                 */
/* -------------------------------------------------------------------------- */

export const BOARD_EDGE_PREFIX = "board-edge:";

export const isBoardEdgeId = (edgeId: string): boolean => edgeId.startsWith(BOARD_EDGE_PREFIX);

/**
 * `board-edge:<boardId>:<projectId>` — the membership itself, spelled as an id.
 *
 * `board_projects` has no surrogate key (its replica identity is the composite pair, docs/01
 * §9.7), so the edge id *is* the pair. That is what turns a Delete keypress back into
 * `removeProjectFromBoard(boardId, projectId)` with no lookup, and what makes the optimistic sets
 * in `CanvasView` plain string sets.
 */
export const boardEdgeId = (boardId: string, projectId: string): string =>
  `${BOARD_EDGE_PREFIX}${boardId}:${projectId}`;

/** The pair `boardEdgeId` encoded, or `null` for anything that is not a board edge id. */
export function parseBoardEdgeId(
  edgeId: string,
): { readonly boardId: string; readonly projectId: string } | null {
  if (!isBoardEdgeId(edgeId)) return null;
  const rest = edgeId.slice(BOARD_EDGE_PREFIX.length);
  const split = rest.indexOf(":");
  // A uuid contains no colon, so exactly one separator with text on both sides is well formed.
  if (split <= 0 || split >= rest.length - 1) return null;
  return { boardId: rest.slice(0, split), projectId: rest.slice(split + 1) };
}

/**
 * A board in focus lifts its spokes to this much alpha — the *floor*, not a replacement, so a
 * line the owner deliberately made louder is never quietened by focusing its board. The resting
 * value (0.7: a board is a visible matrix, not a hint) is `EDGE_DEFAULTS.board` in `edge-style.ts`.
 */
const BOARD_EDGE_ACTIVE_OPACITY = 0.95;

/**
 * One dashed edge per `board_projects` row, from the board card to each member.
 *
 * Derived, never persisted: `project_edges` is the only edge table (docs/01 §3), and membership
 * is not a project dependency. They are nevertheless **selectable and deletable**: the
 * gesture that creates a membership is dragging a wire, so the gesture that ends one has to be
 * cutting that same wire, and `onEdgesDelete` in `CanvasView` tells the two kinds apart by the
 * `board-edge:` prefix. Tag edges stay inert — a tag link is still picker-only.
 *
 * `pendingIds` are memberships the server has not confirmed yet (the optimistic edge drawn the
 * moment the wire is dropped); `removedIds` are memberships cut on screen whose delete is still
 * in flight. Both are reconciled against the snapshot by the caller, so a failed write simply
 * drops its id and the edge appears/disappears again.
 */
export function toBoardEdges(
  boards: readonly BoardRow[],
  boardProjects: readonly BoardProjectRow[],
  options: {
    readonly activeSlug?: string | null;
    readonly selectedIds?: ReadonlySet<string>;
    readonly pendingIds?: ReadonlySet<string>;
    readonly removedIds?: ReadonlySet<string>;
    /** Unsaved spoke edits, keyed by `boardEdgeId`, same as `toFlowEdges`. */
    readonly overrides?: EdgeOverrides;
  } = {},
): Edge[] {
  const { activeSlug = null, selectedIds, pendingIds, removedIds, overrides } = options;
  const byId = new Map(boards.map((board) => [board.id, board]));

  const seen = new Set<string>();
  const edges: Edge[] = [];

  // `row` is the `board_projects` row when the membership is real, and `undefined` while the link
  // is still only optimistic (dropped from a drag, INSERT not yet echoed) — an optimistic spoke
  // has no text and no style yet, which is exactly what the column defaults say.
  const push = (
    boardIdValue: string,
    projectId: string,
    row?: BoardProjectRow | undefined,
  ): void => {
    const id = boardEdgeId(boardIdValue, projectId);
    if (seen.has(id)) return;
    seen.add(id);
    if (removedIds?.has(id) === true) return;

    const board = byId.get(boardIdValue);
    if (board === undefined) return;

    const active = activeSlug !== null && board.slug === activeSlug;
    const selected = selectedIds?.has(id) === true;
    const colour = TAG_SWATCH[tagColour(board.colour)];

    // The spoke carries the same two editable fields a project edge does. The board's
    // own colour is the *fallback* stroke: an explicit `style.colour` is the owner overruling it
    // on this one line, which is the whole point of the editor.
    const override = overrides?.get(id);
    const style = override?.style ?? readEdgeStyle(row?.style);
    const paint = resolveEdgeStyle("board", style, { fallbackStroke: colour });
    const label = edgeLabelText(
      override?.label !== undefined ? override.label : (row?.label ?? null),
      style,
    );

    edges.push({
      id,
      source: boardNodeId(boardIdValue),
      target: projectId,
      sourceHandle: BOARD_SOURCE_HANDLE,
      targetHandle: CLOUD_TARGET_HANDLE,
      // Straight, not bezier: a board fans out to its members like spokes, and the curved
      // default looped around clouds that sit above or beside the card.
      type: EDITABLE_EDGE_TYPE,
      selected,
      selectable: true,
      deletable: true,
      // No per-edge `focusable: true` here: it overrode the canvas's global
      // `edgesFocusable={false}` and kept every membership spoke in the tab order, invisible.
      // An edge is selected with the pointer and Enter then opens its editor (`CanvasView`).
      ...labelProps(label),
      style: {
        // Selection is Teal everywhere on this canvas (`toFlowEdges` does the same), so the
        // wire about to be cut is unmistakable; the docs/03 dash stays either way.
        stroke: selected ? EDGE_SELECTED_STROKE : paint.stroke,
        strokeWidth: selected ? paint.width + SELECTED_WIDTH_BONUS : paint.width,
        ...(paint.dasharray === undefined ? {} : { strokeDasharray: paint.dasharray }),
        strokeOpacity: selected
          ? 1
          : active
            ? Math.max(paint.opacity, BOARD_EDGE_ACTIVE_OPACITY)
            : paint.opacity,
      },
      data: { kind: "board", family: "board", straight: true },
    } satisfies Edge);
  };

  for (const link of boardProjects) push(link.board_id, link.project_id, link);
  for (const id of pendingIds ?? []) {
    const parsed = parseBoardEdgeId(id);
    if (parsed !== null) push(parsed.boardId, parsed.projectId);
  }

  return edges;
}

/* -------------------------------------------------------------------------- */
/* Retiring an optimistic edge edit                                   */
/* -------------------------------------------------------------------------- */

const sameStyle = (a: EdgeStyle, b: EdgeStyle): boolean =>
  a.dash === b.dash &&
  a.colour === b.colour &&
  a.width === b.width &&
  (a.show_label ?? true) === (b.show_label ?? true);

/** "No text" has three spellings (`null`, `""`, whitespace) and they all compare equal. */
const sameLabel = (a: string | null | undefined, b: string | null): boolean =>
  a === undefined || (a ?? "").trim() === (b ?? "").trim();

const overrideLanded = (
  override: EdgeOverride,
  row: { readonly kind?: EdgeKind; readonly label: string | null; readonly style: unknown },
): boolean =>
  (override.kind === undefined || row.kind === undefined || override.kind === row.kind) &&
  sameLabel(override.label, row.label) &&
  (override.style === undefined || sameStyle(override.style, readEdgeStyle(row.style)));

/**
 * Drop the previews the server has caught up with — `prunePending` for edge edits.
 *
 * An override that is still in the map after its `UPDATE` has landed would pin the line to a
 * stale look forever (and quietly overrule an edit made in another tab), so this runs on every
 * snapshot exactly the way the position overrides do. An override whose row has gone away is
 * dropped too: the line it describes is no longer on the canvas.
 */
export function pruneEdgeOverrides(
  overrides: EdgeOverrides,
  edges: readonly ProjectEdgeRow[],
  boardProjects: readonly BoardProjectRow[],
): EdgeOverrides {
  if (overrides.size === 0) return overrides;

  const edgeById = new Map(edges.map((edge) => [edge.id, edge]));
  const memberById = new Map(
    boardProjects.map((link) => [boardEdgeId(link.board_id, link.project_id), link]),
  );

  const next = new Map(overrides);
  let changed = false;

  for (const [id, override] of overrides) {
    const row = isBoardEdgeId(id) ? memberById.get(id) : edgeById.get(id);
    if (row === undefined || overrideLanded(override, row)) {
      next.delete(id);
      changed = true;
    }
  }

  return changed ? next : overrides;
}
