import { describe, expect, it } from "vitest";
import { center, edgePoints, exitPoint, midpoint, pathData, pointAt } from "./map-geometry";

const box = { x: 0, y: 0, w: 100, h: 50 };

describe("map geometry", () => {
  it("finds the box centre", () => {
    expect(center(box)).toEqual([50, 25]);
  });

  it("leaves a box through the side the target is on", () => {
    expect(exitPoint(box, [300, 25])).toEqual([100, 25]); // right
    expect(exitPoint(box, [-200, 25])).toEqual([0, 25]); // left
    expect(exitPoint(box, [50, 400])).toEqual([50, 50]); // bottom
    expect(exitPoint(box, [50, -400])).toEqual([50, 0]); // top
  });

  it("leaves through a corner side on a diagonal, never inside the box", () => {
    const [x, y] = exitPoint(box, [250, 125]); // slope 0.5: hits the right side at y = 50
    expect(x).toBeCloseTo(100);
    expect(y).toBeCloseTo(50);
  });

  it("stays at the centre when the target is inside the box", () => {
    expect(exitPoint(box, [60, 30])).toEqual([50, 25]);
  });

  it("routes through via points and clips both ends at the boxes", () => {
    const to = { x: 300, y: 200, w: 100, h: 50 };
    const points = edgePoints(box, to, [
      [150, 25],
      [150, 225],
    ]);
    expect(points).toEqual([
      [100, 25],
      [150, 25],
      [150, 225],
      [300, 225],
    ]);
    expect(pathData(points)).toBe("M100 25 L150 25 L150 225 L300 225");
  });

  it("puts the label half way along the whole line", () => {
    expect(
      midpoint([
        [0, 0],
        [100, 0],
      ]),
    ).toEqual([50, 0]);
    expect(
      midpoint([
        [0, 0],
        [100, 0],
        [100, 100],
      ]),
    ).toEqual([100, 0]);
    expect(
      midpoint([
        [0, 0],
        [0, 10],
        [0, 30],
      ]),
    ).toEqual([0, 15]);
  });

  it("can put the label elsewhere along the line, to clear a crossing", () => {
    expect(
      pointAt(
        [
          [0, 0],
          [100, 0],
        ],
        0.3,
      ),
    ).toEqual([30, 0]);
  });
});
