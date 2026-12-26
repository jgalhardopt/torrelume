import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ReactFlowProvider, type NodeProps } from "@xyflow/react";
import { RegionNode, regionChipCounterScale } from "./RegionNode";
import type { RegionNodeType } from "./graph-to-flow";

/**
 * `<NodeResizer>` drives its handles with d3-drag against a measured, laid-out flow,
 * which jsdom has none of — so it is replaced by a button that fires `onResizeEnd` with a known
 * box. What is under test here is the *contract* `RegionNode` has with it (what it forwards, and
 * with which id), not React Flow's resizer.
 */
vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    NodeResizer: ({
      isVisible,
      minWidth,
      minHeight,
      color,
      onResizeEnd,
    }: {
      isVisible?: boolean;
      minWidth?: number;
      minHeight?: number;
      color?: string;
      onResizeEnd?: (event: unknown, params: Record<string, number>) => void;
    }) =>
      isVisible === false ? null : (
        <button
          type="button"
          data-testid="mock-resizer"
          data-min-width={minWidth}
          data-min-height={minHeight}
          data-color={color}
          onClick={() =>
            onResizeEnd?.(null, { x: 12, y: 34, width: 640, height: 480, direction: 0 })
          }
        >
          resize
        </button>
      ),
  };
});

const REGION = "r1";

function renderRegion(
  data: Partial<RegionNodeType["data"]> = {},
  options: {
    selected?: boolean;
    onResize?: (regionId: string, bounds: Record<string, number>) => void;
    onRename?: (regionId: string, title: string) => void;
    onEdit?: (regionId: string) => void;
  } = {},
) {
  const props = {
    id: `region:${REGION}`,
    type: "region",
    data: {
      regionId: REGION,
      title: "Studio",
      colour: "teal",
      opacity: 0.12,
      ...data,
    },
    selected: options.selected ?? false,
    dragging: false,
    isConnectable: false,
    zIndex: -1,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
    deletable: true,
    draggable: true,
    selectable: true,
  } as unknown as NodeProps<RegionNodeType>;

  return render(
    <ReactFlowProvider>
      <RegionNode
        {...props}
        onResize={options.onResize as never}
        onRename={options.onRename}
        onEdit={options.onEdit}
      />
    </ReactFlowProvider>,
  );
}

describe("RegionNode", () => {
  it("paints one brand colour, the chosen opacity and a border at twice it", () => {
    renderRegion({ colour: "orange", opacity: 0.3 });

    const node = screen.getByTestId("region-node");
    expect(node).toHaveAttribute("data-colour", "orange");
    expect(node.style.getPropertyValue("--region-node-colour")).toBe("#ff8c42");
    expect(node.style.getPropertyValue("--region-node-opacity")).toBe("0.3");
    expect(node.style.getPropertyValue("--region-node-border-opacity")).toBe("0.6");
  });

  it("clamps the border alpha at 1 for the loudest region the slider allows", () => {
    renderRegion({ opacity: 0.6 });
    expect(
      screen.getByTestId("region-node").style.getPropertyValue("--region-node-border-opacity"),
    ).toBe("1");
  });

  it("falls back to the neutral colour for a value outside the enum", () => {
    renderRegion({ colour: "chartreuse" });
    expect(screen.getByTestId("region-node")).toHaveAttribute("data-colour", "muted");
  });

  it("shows a placeholder for an unnamed region so there is still something to grab", () => {
    renderRegion({ title: "" });

    const title = screen.getByTestId("region-node-title");
    expect(title).toHaveTextContent("Região");
    expect(title).toHaveAttribute("data-untitled", "true");
  });

  it("renders the four 12 px drag strips that make the border — and only it — draggable", () => {
    renderRegion();

    for (const edge of ["top", "right", "bottom", "left"]) {
      expect(screen.getByTestId(`region-node-grab-${edge}`)).toBeInTheDocument();
    }
  });

  it("shows the resizer only while selected, with the 120 px floor and its own colour", () => {
    const { unmount } = renderRegion({ colour: "terracotta" }, { selected: true });

    const resizer = screen.getByTestId("mock-resizer");
    expect(resizer).toHaveAttribute("data-min-width", "120");
    expect(resizer).toHaveAttribute("data-min-height", "120");
    expect(resizer).toHaveAttribute("data-color", "#e2725b");

    unmount();
    renderRegion({}, { selected: false });
    expect(screen.queryByTestId("mock-resizer")).not.toBeInTheDocument();
  });

  it("forwards a finished resize as the region's new box", async () => {
    const onResize = vi.fn();
    const user = userEvent.setup();

    renderRegion({}, { selected: true, onResize });
    await user.click(screen.getByTestId("mock-resizer"));

    expect(onResize).toHaveBeenCalledWith(REGION, { x: 12, y: 34, width: 640, height: 480 });
  });

  it("renames inline on a double-click of the title, and Enter commits", async () => {
    const onRename = vi.fn();
    const user = userEvent.setup();

    renderRegion({}, { onRename });
    await user.dblClick(screen.getByTestId("region-node-title"));

    const input = screen.getByTestId("region-node-input");
    await user.clear(input);
    await user.type(input, "Hotelaria{Enter}");

    expect(onRename).toHaveBeenCalledWith(REGION, "Hotelaria");
  });

  it("Escape abandons the rename and writes nothing", async () => {
    const onRename = vi.fn();
    const user = userEvent.setup();

    renderRegion({}, { onRename });
    await user.dblClick(screen.getByTestId("region-node-title"));
    await user.type(screen.getByTestId("region-node-input"), "x{Escape}");

    expect(onRename).not.toHaveBeenCalled();
    expect(screen.getByTestId("region-node-title")).toHaveTextContent("Studio");
  });

  it("does not write a rename that changed nothing", async () => {
    const onRename = vi.fn();
    const user = userEvent.setup();

    renderRegion({}, { onRename });
    await user.dblClick(screen.getByTestId("region-node-title"));
    await user.tab(); // blur without typing

    expect(onRename).not.toHaveBeenCalled();
  });

  it("opens the panel from the ✎ glyph without letting the click reach the node", async () => {
    const onEdit = vi.fn();
    const onRename = vi.fn();
    const user = userEvent.setup();

    renderRegion({}, { onEdit, onRename });
    await user.click(screen.getByTestId("region-node-edit"));

    expect(onEdit).toHaveBeenCalledWith(REGION);
    expect(screen.queryByTestId("region-node-input")).not.toBeInTheDocument();
  });

  it("offers no ✎ glyph when the canvas passes no editor", () => {
    renderRegion();
    expect(screen.queryByTestId("region-node-edit")).not.toBeInTheDocument();
  });

  /* The chip is counter-scaled against the pane zoom so its screen size (and
     the ✎ target inside it) no longer shrinks with the canvas. */
  it("counter-scales the chip against the pane zoom", () => {
    expect(regionChipCounterScale(1)).toBe(1);
    expect(regionChipCounterScale(0.35)).toBeCloseTo(2.857, 2);
    expect(regionChipCounterScale(2)).toBe(0.5);
  });

  it("falls back to 1 for a zoom it cannot invert", () => {
    expect(regionChipCounterScale(0)).toBe(1);
    expect(regionChipCounterScale(-1)).toBe(1);
    expect(regionChipCounterScale(Number.NaN)).toBe(1);
    expect(regionChipCounterScale(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it("writes the counter-scale onto the chip as a custom property", () => {
    renderRegion();

    expect(
      screen
        .getByTestId("region-node-title")
        .parentElement?.style.getPropertyValue("--region-chip-scale"),
    ).toBe("1");
  });
});
