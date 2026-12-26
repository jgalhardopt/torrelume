"use client";

/**
 * A floating tag pill on the canvas (ADR-0008 §2: "floating tags linking to one or
 * more projects").
 *
 * A tag is a node in its own right, not a badge on a cloud: it carries its own `position`, it
 * is dragged like a cloud, and dashed edges run from it to every project wearing it. The pill
 * is deliberately the quietest thing on the canvas — sans, sentence case, 12 px, one brand colour
 * from the closed `tag_colour` enum — so it annotates the graph instead of competing with it.
 *
 * Clicking it toggles the canvas-wide filter (`?tag=<slug>`), which `CanvasView` owns; this
 * component only reports whether it is the active one through `data.active`.
 *
 * Zoomed out, the pill is drawn larger by as much as the pane shrinks it, so its name stays 12 px on
 * screen; further out than `HIDDEN_BELOW` the pills would cover the clouds, and none is drawn.
 *
 * Memoised like `CloudNode`: `graph-to-flow.ts` keeps `data` identity stable across Realtime
 * events that do not touch this tag, so a task insert somewhere else re-renders nothing here.
 */
import { tr } from "@/i18n/canvas";
import { memo, type CSSProperties } from "react";
import { Handle, Position, useStore, type NodeProps, type ReactFlowState } from "@xyflow/react";
import { TAG_SWATCH, tagColour } from "@/components/tags/tag-colour";
import { isOverviewZoom, quantiseZoom } from "./readable-zoom";
import { TAG_SOURCE_HANDLE, type TagNodeType } from "./graph-to-flow";

/** Unused in practice (nothing connects *into* a tag), but React Flow wants a pair. */
const TAG_TARGET_HANDLE = "tag-in";

/** Under this zoom a cloud is about as small as a pill. */
const HIDDEN_BELOW = 0.35;

/** In the overview's 0.05 steps, so a pinch does not re-render every pill on every frame; 0 = hidden. */
export function tagScale(zoom: number): number {
  if (zoom < HIDDEN_BELOW) return 0;
  return isOverviewZoom(zoom) ? 1 / quantiseZoom(zoom) : 1;
}
const selectScale = (state: ReactFlowState): number => tagScale(state.transform[2]);

export const TagNode = memo(function TagNode({ data, selected }: NodeProps<TagNodeType>) {
  const colour = tagColour(data.colour);
  const scale = useStore(selectScale);

  const className = [
    "tag-node",
    data.active ? "tag-node--active" : "",
    selected === true ? "tag-node--selected" : "",
  ]
    .filter((part) => part.length > 0)
    .join(" ");

  return (
    <div className="tag-node__anchor">
      {/* Both handles are invisible and non-interactive: the tag→project edges are derived
          (`toTagEdges`), and React Flow still needs an anchor to draw them from. They sit outside
          the scaled pill, so the lines do not move with the zoom. */}
      <Handle
        id={TAG_TARGET_HANDLE}
        type="target"
        position={Position.Top}
        isConnectable={false}
        className="tag-node__handle"
      />
      <Handle
        id={TAG_SOURCE_HANDLE}
        type="source"
        position={Position.Bottom}
        isConnectable={false}
        className="tag-node__handle"
      />
      <div
        className={className}
        data-testid="tag-node"
        data-colour={colour}
        data-slug={data.slug}
        data-active={data.active}
        role="button"
        aria-pressed={data.active}
        aria-label={
          data.projectCount === 1
            ? tr("Tag {name}, {projectCount} project", {
                name: data.name,
                projectCount: data.projectCount,
              })
            : tr("Tag {name}, {projectCount} projects", {
                name: data.name,
                projectCount: data.projectCount,
              })
        }
        style={
          {
            "--tag-node-colour": TAG_SWATCH[colour],
            ...(scale > 1 ? { transform: `scale(${scale})` } : {}),
            // Not `display: none`: the lines still need the size of the node.
            ...(scale === 0 ? { visibility: "hidden" } : {}),
          } as CSSProperties
        }
      >
        <span className="tag-node__name">{data.name}</span>
        {data.projectCount === 0 ? null : (
          <span className="tag-node__count">{data.projectCount}</span>
        )}
      </div>
    </div>
  );
});
