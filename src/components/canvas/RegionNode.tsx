"use client";

/**
 * A background region on the canvas: a translucent box that marks the area where some projects
 * live.
 *
 * It is the quietest thing on the canvas by construction: a rounded rectangle
 * (`--radius-node`, docs/03 §1) filled with one brand colour at the opacity the owner chose,
 * bordered at twice that alpha, with the title set in 12 px sans, sentence case, in the top-left. No counts,
 * no image, no handles, no pulse — a region says *where*, never *what*.
 *
 * **Pointer events are the whole design.** A React Flow node is a `<div>` the size of its box,
 * and a 480×320 one laid over the graph would swallow every click meant for the clouds inside
 * it. So the fill is inert (`pointer-events: none`, `canvas.css`) and exactly three things take
 * pointer events back:
 *
 *   1. a 12 px strip along each edge (`.region-node__grab`), which is where the box is dragged;
 *   2. the title chip, which selects it, renames it on double-click and opens `RegionDialog`
 *      through the ✎ glyph;
 *   3. `<NodeResizer>`'s own handles, shown only while the region is selected.
 *
 * A click anywhere else falls straight through to whatever is underneath, which is exactly what
 * "background" has to mean. The trade-off is that a region cannot be selected by clicking its
 * middle — deliberate, since that is the gesture the clouds need.
 *
 * Memoised like `CloudNode`, `TagNode` and `BoardNode`: `graph-to-flow.ts` keeps `data` identity
 * stable across Realtime events that do not touch this region.
 */
import { tr } from "@/i18n/canvas";
import { memo, useEffect, useRef, useState, type CSSProperties } from "react";
import { NodeResizer, useViewport, type NodeProps, type OnResizeEnd } from "@xyflow/react";
import { TAG_SWATCH, tagColour } from "@/components/tags/tag-colour";
import { REGION_MIN_SIDE, type RegionBounds, type RegionNodeType } from "./graph-to-flow";

export type RegionNodeProps = NodeProps<RegionNodeType> & {
  /** Commit a drag/resize. `CanvasView` debounces and writes `updateRegionBounds`. */
  readonly onResize?: (regionId: string, bounds: RegionBounds) => void;
  /** Commit an inline rename. `CanvasView` writes `updateRegion(id, { title })`. */
  readonly onRename?: (regionId: string, title: string) => void;
  /** Open `RegionDialog` — the ✎ glyph, the counterpart of `BoardNode`'s. */
  readonly onEdit?: (regionId: string) => void;
};

/** docs/01 §9.9 — `check (char_length(title) <= 80)`. */
const TITLE_MAX = 80;

/** What an unnamed region shows, so the chip is still a visible grab target. */
const UNTITLED = tr("Region");

/**
 * The ✎ chip was a 20 px element inside the zoomed pane: at the persisted
 * zoom the measured target was 9×9 px, and it only appeared on hover, which touch never fires.
 * Counter-scaling the chip by `1 / zoom` keeps it the size it says it is at every zoom level,
 * so the CSS target size *is* the on-screen target size (44 px on coarse pointers, below).
 * Non-finite or non-positive zooms fall back to 1, which is React Flow's own default.
 */
export function regionChipCounterScale(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 1;
  return 1 / zoom;
}

/** The four 12 px strips that make the border draggable while the fill stays inert. */
const EDGES = ["top", "right", "bottom", "left"] as const;

export const RegionNode = memo(function RegionNode({
  data,
  selected,
  onResize,
  onRename,
  onEdit,
}: RegionNodeProps) {
  const colour = tagColour(data.colour);
  const swatch = TAG_SWATCH[colour];

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(data.title);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // One number, read straight from the pane: the chip (and the ✎ inside it)
  // is counter-scaled so its screen size no longer depends on the canvas zoom.
  const { zoom } = useViewport();

  // A rename landing from another tab while this one is not editing must win; while it *is*
  // editing, the keystrokes in hand win, or the field would fight the user.
  useEffect(() => {
    if (!editing) setDraft(data.title);
  }, [data.title, editing]);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const commit = (): void => {
    setEditing(false);
    const next = draft.trim().slice(0, TITLE_MAX);
    if (next === data.title) return;
    onRename?.(data.regionId, next);
  };

  const handleResizeEnd: OnResizeEnd = (_event, params) => {
    onResize?.(data.regionId, {
      x: params.x,
      y: params.y,
      width: params.width,
      height: params.height,
    });
  };

  return (
    <div
      className={`region-node${selected === true ? " region-node--selected" : ""}`}
      data-testid="region-node"
      data-colour={colour}
      data-region-id={data.regionId}
      style={
        {
          "--region-node-colour": swatch,
          "--region-node-opacity": data.opacity,
          // The border is the fill at twice the alpha: one slider, two surfaces that stay in
          // proportion, so a very faint region still has an edge you can find.
          "--region-node-border-opacity": Math.min(1, data.opacity * 2),
        } as CSSProperties
      }
    >
      {/* Only rendered while selected, so a resting canvas shows no handles at all. The colour
          is the region's own — the same rule the board card's connection dot follows. */}
      <NodeResizer
        isVisible={selected === true}
        color={swatch}
        minWidth={REGION_MIN_SIDE}
        minHeight={REGION_MIN_SIDE}
        onResizeEnd={handleResizeEnd}
      />

      {EDGES.map((edge) => (
        <span
          key={edge}
          aria-hidden="true"
          data-edge={edge}
          className="region-node__grab"
          data-testid={`region-node-grab-${edge}`}
        />
      ))}

      <div
        className="region-node__chip"
        style={
          {
            "--region-chip-scale": String(regionChipCounterScale(zoom)),
          } as CSSProperties
        }
      >
        {editing ? (
          <input
            ref={inputRef}
            // `nodrag nopan nowheel`: typing (and selecting text with the mouse) inside a node
            // must not pan the canvas or start a drag.
            className="region-node__input nodrag nopan nowheel"
            data-testid="region-node-input"
            aria-label={tr("Region title")}
            value={draft}
            maxLength={TITLE_MAX}
            autoComplete="off"
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                commit();
              }
              if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setDraft(data.title);
                setEditing(false);
              }
            }}
          />
        ) : (
          <span
            className="region-node__title"
            data-testid="region-node-title"
            data-untitled={data.title.length === 0}
            // Double-click renames in place; double-clicking the *frame* opens the dialog
            // (`CanvasView.onNodeDoubleClick`), so the two gestures never collide.
            onDoubleClick={(event) => {
              event.stopPropagation();
              if (onRename !== undefined) setEditing(true);
            }}
          >
            {data.title.length === 0 ? UNTITLED : data.title}
          </span>
        )}

        {onEdit === undefined ? null : (
          <button
            type="button"
            className="region-node__edit nodrag nopan"
            data-testid="region-node-edit"
            aria-label={tr("Edit region {value}", {
              value: data.title.length === 0 ? UNTITLED : data.title,
            })}
            onClick={(event) => {
              event.stopPropagation();
              onEdit(data.regionId);
            }}
          >
            <span aria-hidden="true">✎</span>
          </button>
        )}
      </div>
    </div>
  );
});
