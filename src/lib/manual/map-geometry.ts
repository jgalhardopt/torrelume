/**
 * Geometry of the manual's "map" block: the arrows between the boxes of "How it fits together".
 *
 * Pure functions (no React, no DOM) for the renderer and the tests: a connection leaves the edge of
 * its first box, passes through the `via` points (if any) and reaches the edge of the second; its
 * number sits half way.
 */

export type Point = readonly [number, number];

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export function center(box: Box): Point {
  return [box.x + box.w / 2, box.y + box.h / 2];
}

/**
 * Where the segment from the box's center to `toward` crosses the box's edge. With `toward` inside
 * the box it is the center (there is no edge to cross).
 */
export function exitPoint(box: Box, toward: Point): Point {
  const [cx, cy] = center(box);
  const dx = toward[0] - cx;
  const dy = toward[1] - cy;
  const halfW = box.w / 2;
  const halfH = box.h / 2;
  const tx = dx === 0 ? Infinity : halfW / Math.abs(dx);
  const ty = dy === 0 ? Infinity : halfH / Math.abs(dy);
  const t = Math.min(tx, ty);
  if (!Number.isFinite(t) || t >= 1) return [cx, cy];
  return [cx + dx * t, cy + dy * t];
}

/** The arrow's points: the edge of the first box, the `via` points, the edge of the second. */
export function edgePoints(from: Box, to: Box, via: readonly Point[] = []): Point[] {
  const first = via[0] ?? center(to);
  const last = via[via.length - 1] ?? center(from);
  return [exitPoint(from, first), ...via, exitPoint(to, last)];
}

export function pathData(points: readonly Point[]): string {
  return points
    .map(([x, y], index) => `${index === 0 ? "M" : "L"}${round(x)} ${round(y)}`)
    .join(" ");
}

/** The point half way along the line (where the number sits by default). */
export function midpoint(points: readonly Point[]): Point {
  return pointAt(points, 0.5);
}

/** The point at `fraction` (0–1) of the line's length. */
export function pointAt(points: readonly Point[], fraction: number): Point {
  const segments: { a: Point; b: Point; length: number }[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]!;
    const b = points[i]!;
    segments.push({ a, b, length: Math.hypot(b[0] - a[0], b[1] - a[1]) });
  }
  if (segments.length === 0) return points[0] ?? [0, 0];
  let remaining =
    segments.reduce((sum, segment) => sum + segment.length, 0) * Math.min(1, Math.max(0, fraction));
  for (const { a, b, length } of segments) {
    if (remaining <= length) {
      const t = length === 0 ? 0 : remaining / length;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    remaining -= length;
  }
  return segments[segments.length - 1]!.b;
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}
