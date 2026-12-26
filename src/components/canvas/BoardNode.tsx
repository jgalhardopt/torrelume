"use client";

/**
 * A board title card on the canvas: it has no content of its own, only a title and an optional
 * image, and it can be linked to several projects.
 *
 * The opposite of `TagNode` in loudness and the same in kind. A tag is a whisper that annotates
 * a cloud; a board is the *title over a region of the matrix*, so it is a 240×140 card with the
 * title set in Space Grotesk (docs/03 §1's display face) and the member count in mono beside it.
 * The image is background, not subject: it sits behind the text at low opacity under a dark
 * scrim, because a legible title is the whole point of the card and a photo competing with it
 * would defeat the grouping.
 *
 * Exactly one brand colour per card, from the closed `tag_colour` enum, applied through one
 * custom property (`--board-node-colour`) so `canvas.css` owns every paint decision.
 *
 * Clicking toggles the group focus (`?board=<slug>`) and double-clicking (or the edit glyph that
 * appears on hover) opens `BoardDialog` — both owned by `CanvasView`; this component only
 * reports whether it is the board in focus through `data.active`.
 *
 * Its handles are *live*: dragging a wire from the card to a cloud is how a project
 * joins the group, and cutting that dashed edge is how it leaves. There is one on
 * each of the four sides, the same four a cloud has (`RimHandles`), and they are invisible until
 * the card is hovered or selected, exactly like a cloud's (`canvas.css`).
 *
 * Memoised like `CloudNode` and `TagNode`: `graph-to-flow.ts` keeps `data` identity stable
 * across Realtime events that do not touch this board.
 */
import { tr } from "@/i18n/canvas";
import { memo, type CSSProperties } from "react";
import { Handle, NodeResizer, Position, type NodeProps, type OnResizeEnd } from "@xyflow/react";
import { TAG_SWATCH, tagColour } from "@/components/tags/tag-colour";
import {
  BOARD_NODE_MAX_HEIGHT,
  BOARD_NODE_MAX_WIDTH,
  BOARD_NODE_MIN_HEIGHT,
  BOARD_NODE_MIN_WIDTH,
  NODE_COVER_OPACITY_DEFAULT,
  NODE_DROP_HANDLE,
  type BoardNodeType,
  type NodeSize,
} from "./graph-to-flow";
import { RimHandles } from "./RimHandles";

export type BoardNodeProps = NodeProps<BoardNodeType> & {
  /** Opens `BoardDialog`. Passed down by `CanvasView` through the node-type factory. */
  readonly onEdit?: (boardId: string) => void;
  /**
   * Commit a corner drag. `CanvasView` paints it optimistically and debounces
   * `updateBoardNodeStyle({ node_width, node_height })`. A card is not square, so both sides
   * travel together.
   */
  readonly onResize?: (boardId: string, size: NodeSize) => void;
};

export const BoardNode = memo(function BoardNode({
  data,
  selected,
  isConnectable,
  onEdit,
  onResize,
}: BoardNodeProps) {
  const colour = tagColour(data.colour);

  const className = [
    "board-node",
    data.active ? "board-node--active" : "",
    selected === true ? "board-node--selected" : "",
  ]
    .filter((part) => part.length > 0)
    .join(" ");

  const handleResizeEnd: OnResizeEnd = (_event, params) => {
    onResize?.(data.boardId, {
      width: Math.round(params.width),
      height: Math.round(params.height),
    });
  };

  return (
    <div
      className={className}
      data-testid="board-node"
      data-colour={colour}
      data-slug={data.slug}
      data-active={data.active}
      // Not a button: the focusable element is React Flow's wrapper (Enter opens the focus there),
      // and this card holds a real button of its own.
      role="group"
      aria-current={data.active ? "true" : undefined}
      aria-label={
        data.projectCount === 1
          ? tr("Board {title}, {projectCount} project", {
              title: data.title,
              projectCount: data.projectCount,
            })
          : tr("Board {title}, {projectCount} projects", {
              title: data.title,
              projectCount: data.projectCount,
            })
      }
      style={
        {
          "--board-node-colour": TAG_SWATCH[colour],
          // `boards.image_opacity`. One custom property, so `canvas.css` keeps owning
          // every paint decision and a change to the dial is a repaint, not a re-layout.
          "--board-node-image-opacity": String(data.imageOpacity ?? NODE_COVER_OPACITY_DEFAULT),
        } as CSSProperties
      }
    >
      {/* The manual size override, the card's twin of the cloud's. Two independent
          ranges rather than a locked aspect ratio: a board is a title over a group and is often
          deliberately wide and short. Handles only while the card is selected, and bounded by
          the numbers `20260917000025_node_style.sql` checks. */}
      <NodeResizer
        isVisible={selected === true && onResize !== undefined}
        color={TAG_SWATCH[colour]}
        minWidth={BOARD_NODE_MIN_WIDTH}
        minHeight={BOARD_NODE_MIN_HEIGHT}
        maxWidth={BOARD_NODE_MAX_WIDTH}
        maxHeight={BOARD_NODE_MAX_HEIGHT}
        onResizeEnd={handleResizeEnd}
      />

      {data.imageUrl === null ? null : (
        // Not `next/image`: the Supabase storage host is not in `next.config.ts`
        // `images.remotePatterns`, and a 320 px thumb needs no optimiser.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={data.imageUrl}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          draggable={false}
          data-testid="board-node-image"
          className="board-node__image"
        />
      )}

      <div className="board-node__body">
        <span className="board-node__title">{data.title}</span>
        {/* 11 px mono (`canvas.css`) and gone entirely when the board groups nothing:
            "0 projetos" under a title is noise, and the `aria-label` on the card already says it
            for anyone who needs the number read out. */}
        {data.projectCount === 0 ? null : (
          <span className="board-node__count" data-testid="board-node-count">
            {data.projectCount} {data.projectCount === 1 ? tr("project") : tr("projects")}
          </span>
        )}
      </div>

      {onEdit === undefined ? null : (
        <button
          type="button"
          className="board-node__edit nodrag nopan"
          data-testid="board-node-edit"
          aria-label={tr("Edit board {title}", { title: data.title })}
          onClick={(event) => {
            // The card itself toggles the group focus; the glyph must not do both.
            event.stopPropagation();
            onEdit(data.boardId);
          }}
        >
          <span aria-hidden="true">✎</span>
        </button>
      )}

      {/* The card's own drop box, the twin of `.cloud__drop`: full-size, invisible,
          `pointer-events: none` until a wire is in flight (`isConnectableStart={false}`), so a
          drop anywhere on the card joins *this* board and a click still drags it. */}
      <Handle
        id={NODE_DROP_HANDLE}
        type="target"
        position={Position.Top}
        isConnectable={isConnectable}
        isConnectableStart={false}
        className="board-node__drop"
      />

      {/* The same 24 px grab boxes `CloudNode` renders, one per side, in the
          board's own colour. The canvas runs `connectionMode="loose"`: the wire may be pulled out
          of the card onto a cloud or dropped onto the card from one, and `connect.ts` normalises
          whichever direction it was drawn into `{ boardId, projectId }`. After the drop box in
          the DOM so they paint (and are hit) above it. */}
      <RimHandles className="board-node__handle" isConnectable={isConnectable} />
    </div>
  );
});
