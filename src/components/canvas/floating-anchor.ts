/**
 * Where a connective line meets a node when the node can be wired from any side.
 *
 * React Flow anchors an edge on the handle the edge *names*, so a line between two clouds always
 * left the right rim and arrived at the left one — even when the target sat directly above, in
 * which case the line looped out sideways and back. Now that every cloud and board card carries
 * a grab point on all four sides (`NODE_RIM_HANDLES`), the line should meet the node on the side
 * that *faces the other node*, whichever handle the wire was originally dragged from.
 *
 * This module is the arithmetic for that, kept pure so it can be tested without React Flow:
 * given two node boxes in flow coordinates, it returns the point on each node's outline where
 * the centre-to-centre line crosses it, plus the `Position` of that side (which is what the
 * bezier helper uses to aim its control points). Both a cloud and a board card are painted as
 * rounded rectangles (`border-radius: var(--radius-node)`, `canvas.css`), so the outline is a
 * rectangle whose four corners are quarter-circles: the ray from the centre is intersected with
 * the wall it reaches first and, when that point falls inside a corner's rounding, with the
 * corner's circle instead — so the line ends *on* the rim and never a few pixels inside or
 * outside it.
 *
 * The same rule serves both edge families: a dependency (bezier) and a board spoke (straight).
 */
import { Position } from "@xyflow/react";

/**
 * `--radius-node` in `globals.css`, in px — the corner rounding of a cloud and a board card. A
 * flow unit is a CSS pixel at zoom 1, so the token is used as-is.
 */
export const NODE_CORNER_RADIUS = 28;

/** A node's box in *flow* units, as `useInternalNode` reports it (absolute position + size). */
export type NodeBox = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Corner rounding; clamped to half the shorter side, so `Infinity` means "a pill". */
  readonly radius: number;
};

/** The anchor point and the side of the node it sits on. */
export type Anchor = {
  readonly x: number;
  readonly y: number;
  readonly position: Position;
};

const centreOf = (box: NodeBox): { x: number; y: number } => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2,
});

/**
 * The point on `from`'s outline where the straight line to `towards`'s centre leaves it.
 *
 * When the two centres coincide (a node dropped exactly on another, or a not-yet-measured node
 * of zero size) there is no direction to speak of, so the anchor is the centre and the side is
 * `Right` — the line degenerates to a point rather than to `NaN`.
 */
export function floatingAnchor(from: NodeBox, towards: NodeBox): Anchor {
  const c = centreOf(from);
  const o = centreOf(towards);
  const dx = o.x - c.x;
  const dy = o.y - c.y;

  if (dx === 0 && dy === 0) return { x: c.x, y: c.y, position: Position.Right };

  // 1. The rectangle: walk along the ray until the first wall. `Infinity` when the ray is
  //    exactly horizontal or vertical, which `Math.min` handles naturally.
  const halfW = from.width / 2;
  const halfH = from.height / 2;
  const tX = dx === 0 ? Number.POSITIVE_INFINITY : halfW / Math.abs(dx);
  const tY = dy === 0 ? Number.POSITIVE_INFINITY : halfH / Math.abs(dy);
  let t = Math.min(tX, tY);

  const position =
    tX <= tY ? (dx > 0 ? Position.Right : Position.Left) : dy > 0 ? Position.Bottom : Position.Top;

  // 2. The corners: if the wall hit lies within a corner's rounding, the true outline there is
  //    the quarter-circle, so intersect the ray with that circle instead. The centre is inside
  //    the shape, so the quadratic always has a positive root and the larger one is the exit.
  const r = Math.min(from.radius, halfW, halfH);
  const innerW = halfW - r;
  const innerH = halfH - r;
  const qx = dx * t;
  const qy = dy * t;
  if (r > 0 && Math.abs(qx) > innerW && Math.abs(qy) > innerH) {
    const kx = Math.sign(qx) * innerW;
    const ky = Math.sign(qy) * innerH;
    const a = dx * dx + dy * dy;
    const b = -2 * (dx * kx + dy * ky);
    const k = kx * kx + ky * ky - r * r;
    t = (-b + Math.sqrt(Math.max(0, b * b - 4 * a * k))) / (2 * a);
  }

  return { x: c.x + dx * t, y: c.y + dy * t, position };
}

/** Both ends of a line at once — each anchored on the side that faces the other node. */
export function floatingAnchors(
  source: NodeBox,
  target: NodeBox,
): { readonly source: Anchor; readonly target: Anchor } {
  return { source: floatingAnchor(source, target), target: floatingAnchor(target, source) };
}

/**
 * What `useInternalNode` hands `EditableEdge`, reduced to the box `floatingAnchor` needs — or
 * `null` when the node is unknown or has no size yet (the first frame before React Flow has
 * measured it), in which case the edge falls back to the handle-anchored geometry React Flow
 * computed for it.
 */
export function nodeBox(
  node:
    | {
        readonly width?: number;
        readonly height?: number;
        readonly measured?: { readonly width?: number; readonly height?: number };
        readonly internals: {
          readonly positionAbsolute: { readonly x: number; readonly y: number };
        };
      }
    | undefined,
): NodeBox | null {
  if (node === undefined) return null;
  const width = node.measured?.width ?? node.width;
  const height = node.measured?.height ?? node.height;
  if (width === undefined || height === undefined || width <= 0 || height <= 0) return null;

  return {
    x: node.internals.positionAbsolute.x,
    y: node.internals.positionAbsolute.y,
    width,
    height,
    radius: NODE_CORNER_RADIUS,
  };
}
