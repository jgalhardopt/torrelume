import { Position } from "@xyflow/react";
import { describe, expect, it } from "vitest";
import {
  NODE_CORNER_RADIUS,
  floatingAnchor,
  floatingAnchors,
  nodeBox,
  type NodeBox,
} from "./floating-anchor";

const cloud = (x: number, y: number, size = 160): NodeBox => ({
  x,
  y,
  width: size,
  height: size,
  radius: NODE_CORNER_RADIUS,
});

const board = (x: number, y: number): NodeBox => ({
  x,
  y,
  width: 240,
  height: 140,
  radius: NODE_CORNER_RADIUS,
});

// "all projects and boards should be linkable from all sides": the line meets each
// node on the side that faces the other one, whichever handle the wire was dragged from.
describe("floatingAnchor — a cloud (rounded square)", () => {
  it("leaves by the right rim towards a node on the right", () => {
    const anchor = floatingAnchor(cloud(0, 0), cloud(400, 0));
    expect(anchor).toEqual({ x: 160, y: 80, position: Position.Right });
  });

  it("leaves by the left rim towards a node on the left", () => {
    const anchor = floatingAnchor(cloud(400, 0), cloud(0, 0));
    expect(anchor).toEqual({ x: 400, y: 80, position: Position.Left });
  });

  it("leaves by the top rim towards a node above — the case the fixed handles could not do", () => {
    const anchor = floatingAnchor(cloud(0, 400), cloud(0, 0));
    expect(anchor).toEqual({ x: 80, y: 400, position: Position.Top });
  });

  it("leaves by the bottom rim towards a node below", () => {
    const anchor = floatingAnchor(cloud(0, 0), cloud(0, 400));
    expect(anchor).toEqual({ x: 80, y: 160, position: Position.Bottom });
  });

  it("follows the rounded corner at 45° instead of overshooting to the square's corner", () => {
    const anchor = floatingAnchor(cloud(0, 0), cloud(300, 300));
    // The diagonal passes through the corner circle's centre, 52 units out from the cloud's
    // centre on each axis, and exits it 28 / √2 further along each axis.
    const along = 80 - NODE_CORNER_RADIUS + NODE_CORNER_RADIUS / Math.SQRT2;
    expect(anchor.x).toBeCloseTo(80 + along);
    expect(anchor.y).toBeCloseTo(80 + along);
    expect(anchor.position).toBe(Position.Right);
    // Strictly inside the bounding square's corner (160, 160) and outside the inscribed circle.
    expect(anchor.x).toBeLessThan(160);
    expect(Math.hypot(anchor.x - 80, anchor.y - 80)).toBeGreaterThan(80);
  });

  it("uses the wall of a grown cloud", () => {
    // A 320 px cloud (max size) has its wall 160 units from its centre.
    const anchor = floatingAnchor(cloud(0, 0, 320), cloud(1000, 80));
    expect(anchor).toEqual({ x: 320, y: 160, position: Position.Right });
  });

  it("is a true circle when the radius covers the whole side", () => {
    const pill: NodeBox = { ...cloud(0, 0), radius: Number.POSITIVE_INFINITY };
    const anchor = floatingAnchor(pill, cloud(300, 300));
    expect(Math.hypot(anchor.x - 80, anchor.y - 80)).toBeCloseTo(80);
  });

  it("degenerates to the centre when both centres coincide instead of producing NaN", () => {
    const anchor = floatingAnchor(cloud(0, 0), cloud(0, 0));
    expect(anchor).toEqual({ x: 80, y: 80, position: Position.Right });
  });
});

describe("floatingAnchor — a board card (rectangle)", () => {
  it("leaves by the right wall towards a node on the right", () => {
    const anchor = floatingAnchor(board(0, 0), cloud(600, -10));
    expect(anchor).toEqual({ x: 240, y: 70, position: Position.Right });
  });

  it("leaves by the bottom wall towards a node below", () => {
    const anchor = floatingAnchor(board(0, 0), cloud(40, 500));
    expect(anchor).toEqual({ x: 120, y: 140, position: Position.Bottom });
  });

  it("leaves by the top wall towards a node above", () => {
    const anchor = floatingAnchor(board(0, 500), cloud(40, 0));
    expect(anchor).toEqual({ x: 120, y: 500, position: Position.Top });
  });

  it("hits the side wall, not the top, when the other node is only slightly above", () => {
    // Centre (120, 70); other centre (720, 20). The ray reaches x = 240 long before y = 0.
    const anchor = floatingAnchor(board(0, 0), cloud(640, -60));
    expect(anchor.position).toBe(Position.Right);
    expect(anchor.x).toBe(240);
    expect(anchor.y).toBeCloseTo(60);
  });

  it("stays on the outline for a diagonal that clips a corner", () => {
    const anchor = floatingAnchor(board(0, 0), board(1000, 1000));
    // Same slope on both axes: the wider card meets its top/bottom wall first.
    expect(anchor.position).toBe(Position.Bottom);
    expect(anchor.y).toBe(140);
    expect(anchor.x).toBeCloseTo(190);
  });
});

describe("floatingAnchors", () => {
  it("anchors both ends on the sides that face each other", () => {
    const { source, target } = floatingAnchors(board(0, 0), cloud(40, 400));
    expect(source.position).toBe(Position.Bottom);
    expect(target.position).toBe(Position.Top);
    expect(source).toMatchObject({ x: 120, y: 140 });
    expect(target).toMatchObject({ x: 120, y: 400 });
  });
});

describe("nodeBox", () => {
  const at = (x: number, y: number) => ({ internals: { positionAbsolute: { x, y } } });

  it("prefers the measured size and applies the node corner radius", () => {
    expect(nodeBox({ width: 160, measured: { width: 200, height: 200 }, ...at(1, 2) })).toEqual({
      x: 1,
      y: 2,
      width: 200,
      height: 200,
      radius: NODE_CORNER_RADIUS,
    });
  });

  it("falls back to the declared size before the node is measured", () => {
    expect(nodeBox({ width: 240, height: 140, measured: {}, ...at(0, 0) })).toEqual({
      x: 0,
      y: 0,
      width: 240,
      height: 140,
      radius: NODE_CORNER_RADIUS,
    });
  });

  it("is null for an unknown node or one without a size yet", () => {
    expect(nodeBox(undefined)).toBeNull();
    expect(nodeBox({ ...at(0, 0) })).toBeNull();
    expect(nodeBox({ width: 0, height: 0, ...at(0, 0) })).toBeNull();
  });
});
