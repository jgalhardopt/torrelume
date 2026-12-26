"use client";

/**
 * The one edge component every connective line on the canvas renders through.
 *
 * React Flow's built-in edges draw a path and, optionally, an SVG `<text>` label. Two
 * requirements do not fit that:
 *
 *  - **a line can carry text**: a caption on a dark canvas needs a chip, not
 *    bare SVG text, and a project edge and a board spoke have to wear the *same* chip or the two
 *    families read as two products. Rendered in HTML through `EdgeLabelRenderer`, so one CSS rule
 *    in `canvas.css` styles both;
 *  - **a line can be edited**: a line needs a visible way in. Double-clicking
 *    it opens the editor (`CanvasView.onEdgeDoubleClick`), but a double-click is not discoverable,
 *    so a selected line also grows a small ✎ button at its midpoint.
 *
 * Geometry is the only thing that differs between the families: a project edge is the smooth
 * bezier, a board spoke is a straight line (`data.straight`). Both come
 * from React Flow's own path helpers, so the shapes are unchanged.
 *
 * Where the line *meets* each node is no longer the handle the edge names. Every cloud
 * and board card can now be wired from any of its four sides, so the line is anchored on the
 * side that faces the other node, recomputed from the two nodes' live positions
 * (`useInternalNode`, so a drag moves the anchor with the node). The arithmetic is
 * `floating-anchor.ts`; the handle-based `sourceX`/`sourceY` React Flow passes in are only the
 * fallback for the first frame, before a node has been measured.
 *
 * The "open the editor" callback arrives through context rather than `data`, for the reason
 * `CanvasView` wraps `BoardNode` instead of passing a handler in `data`: a function in `data`
 * would change identity on every render and defeat React Flow's own memoisation.
 */
import { tr } from "@/i18n/canvas";
import { createContext, memo, useContext } from "react";
import {
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  getStraightPath,
  useInternalNode,
  useStore,
  type Edge,
  type EdgeProps,
  type EdgeTypes,
} from "@xyflow/react";
import { floatingAnchors, nodeBox } from "./floating-anchor";
import { EDITABLE_EDGE_TYPE } from "./graph-to-flow";
import { isOverviewZoom } from "./readable-zoom";

/** `null` outside a canvas that can edit (tests rendering an edge in isolation, e.g.). */
export const EdgeEditContext = createContext<((edgeId: string) => void) | null>(null);

export const EDIT_EDGE_TITLE = tr("Edit connection");

function EditableEdgeComponent({
  id,
  source,
  target,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style,
  markerEnd,
  label,
  selected,
  data,
  interactionWidth,
}: EdgeProps<Edge>) {
  const onEdit = useContext(EdgeEditContext);
  // ADR-0022 D1 — the label is chrome, not part of a node's card: counter-scaled so it
  // measures 12 px on screen at any zoom, like the region chip.
  const zoom = useStore((state) => state.transform[2]);
  const labelScale = Number.isFinite(zoom) && zoom > 0 ? 1 / zoom : 1;

  // The two ends, re-anchored on the sides that face each other. Subscribing to the
  // nodes (not just reading them once) is what keeps the anchor on the rim while a node is
  // being dragged.
  const sourceBox = nodeBox(useInternalNode(source));
  const targetBox = nodeBox(useInternalNode(target));
  const geometry =
    sourceBox === null || targetBox === null
      ? { sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition }
      : (() => {
          const anchors = floatingAnchors(sourceBox, targetBox);
          return {
            sourceX: anchors.source.x,
            sourceY: anchors.source.y,
            targetX: anchors.target.x,
            targetY: anchors.target.y,
            sourcePosition: anchors.source.position,
            targetPosition: anchors.target.position,
          };
        })();

  // A board fans out to its members like spokes; the curved default looped around clouds sitting
  // above or beside the card, so membership keeps the straight path.
  const [path, labelX, labelY] =
    data?.straight === true ? getStraightPath(geometry) : getBezierPath(geometry);

  // Zoomed out past readable, 12 px labels at every wire cover the names (the overview form of
  // the clouds): a label then shows only on the wire being looked at.
  const text =
    typeof label === "string" && (!isOverviewZoom(zoom) || selected === true) ? label : null;
  const showEdit = selected === true && onEdit !== null;

  return (
    <>
      <BaseEdge id={id} path={path} style={style} markerEnd={markerEnd} {...{ interactionWidth }} />
      {text === null && !showEdit ? null : (
        <EdgeLabelRenderer>
          <div
            className="torrelume-edge-label"
            // The midpoint is a per-frame number, so it cannot be a class: everything else about
            // the chip lives in `canvas.css`.
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px) scale(${labelScale})`,
            }}
            data-testid={`edge-label-${id}`}
          >
            {text === null ? null : <span className="torrelume-edge-label__text">{text}</span>}
            {!showEdit ? null : (
              <button
                type="button"
                className="torrelume-edge-label__edit"
                title={EDIT_EDGE_TITLE}
                aria-label={EDIT_EDGE_TITLE}
                data-testid={`edge-edit-${id}`}
                onClick={(event) => {
                  event.stopPropagation();
                  onEdit(id);
                }}
              >
                ✎
              </button>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

export const EditableEdge = memo(EditableEdgeComponent);

/**
 * Module constant for the same reason `CLOUD_AND_TAG_TYPES` is one: a fresh object here would
 * remount every edge on every render.
 */
export const EDGE_TYPES: EdgeTypes = { [EDITABLE_EDGE_TYPE]: EditableEdge };
