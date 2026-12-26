"use client";

/**
 * The four rim grab points a cloud and a board card share.
 *
 * One component rather than four `<Handle>`s copied into each node, so the two families cannot
 * drift apart: the ids, the sides and the order come from `NODE_RIM_HANDLES` and only the CSS
 * class (which decides the dot's colour and its `z-index` over the node's own drop box) differs.
 *
 * The `source`/`target` type on each is a default direction only: the canvas runs
 * `connectionMode="loose"`, so a drag may start or end on any of the four, and `connect.ts`
 * normalises whichever pair of handles the pointer touched into a pair of node ids.
 */
import { Handle } from "@xyflow/react";
import { NODE_RIM_HANDLES } from "./graph-to-flow";

export type RimHandlesProps = {
  /** `cloud__handle` or `board-node__handle` (`canvas.css`). */
  readonly className: string;
  /** Forwarded to every handle; `undefined` keeps React Flow's default. */
  readonly isConnectable?: boolean;
};

export function RimHandles({ className, isConnectable }: RimHandlesProps) {
  return (
    <>
      {NODE_RIM_HANDLES.map((handle) => (
        <Handle
          key={handle.id}
          id={handle.id}
          type={handle.type}
          position={handle.position}
          isConnectable={isConnectable}
          className={className}
        />
      ))}
    </>
  );
}
