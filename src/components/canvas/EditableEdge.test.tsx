import { Position, ReactFlowProvider, type Node } from "@xyflow/react";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { EditableEdge } from "./EditableEdge";

// The two nodes of every test: a 160 px cloud at the origin and a 240×140 board card straight
// *below* it — the layout the old fixed handles drew a loop for (out of the cloud's right rim,
// round, and into the card's top).
const NODES: Node[] = [
  { id: "p1", type: "cloud", position: { x: 0, y: 0 }, width: 160, height: 160, data: {} },
  { id: "b1", type: "board", position: { x: -40, y: 400 }, width: 240, height: 140, data: {} },
];

// What React Flow would have handed the edge for the `out` → `in` handles it names — the right
// rim of the cloud and the left wall of the card. The edge must *ignore* these once both nodes
// are known.
const HANDLE_GEOMETRY = {
  sourceX: 160,
  sourceY: 80,
  targetX: -40,
  targetY: 470,
  sourcePosition: Position.Right,
  targetPosition: Position.Left,
};

function renderEdge(props: Partial<Parameters<typeof EditableEdge>[0]> = {}, nodes = NODES) {
  return render(
    <ReactFlowProvider initialNodes={nodes}>
      <svg>
        <EditableEdge id="e1" source="p1" target="b1" {...HANDLE_GEOMETRY} {...(props as object)} />
      </svg>
    </ReactFlowProvider>,
  );
}

const pathOf = (container: HTMLElement): string =>
  container.querySelector("path.react-flow__edge-path")?.getAttribute("d") ?? "";

// The line meets each node on the side facing the other node, not on the handle the
// edge happens to name.
describe("EditableEdge — floating anchors", () => {
  it("draws a straight board spoke from the cloud's bottom rim to the card's top wall", () => {
    const { container } = renderEdge({ data: { straight: true } });

    // Cloud centre (80, 80), card centre (80, 470): a vertical line, so the anchors are the
    // bottom wall of the cloud (80, 160) and the top of the card (80, 400).
    expect(pathOf(container)).toBe("M 80,160L 80,400");
  });

  it("aims a bezier out of the facing sides, not the named handles", () => {
    const { container } = renderEdge();

    const d = pathOf(container);
    // Starts at the bottom rim and ends at the card's top wall …
    expect(d.startsWith("M80,160 ")).toBe(true);
    expect(d.endsWith(" 80,400")).toBe(true);
    // … and its control points run vertically (a `Bottom` → `Top` bezier bulges along y, so the
    // x of every control point is the anchor's own x).
    expect(d).toBe("M80,160 C80,280 80,280 80,400");
  });

  it("falls back to the handle geometry while a node has no size yet", () => {
    const unmeasured = NODES.map((node) =>
      node.id === "b1" ? { ...node, width: undefined, height: undefined } : node,
    );
    const { container } = renderEdge({ data: { straight: true } }, unmeasured);

    expect(pathOf(container)).toBe("M 160,80L -40,470");
  });
});
