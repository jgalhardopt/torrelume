import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ReactFlowProvider, type NodeProps } from "@xyflow/react";
import { BoardNode, type BoardNodeProps } from "./BoardNode";
import {
  BOARD_SOURCE_HANDLE,
  BOARD_TARGET_HANDLE,
  NODE_DROP_HANDLE,
  NODE_RIM_HANDLES,
  type BoardNodeType,
} from "./graph-to-flow";

function renderBoard(
  over: Partial<BoardNodeType["data"]> = {},
  extra: Partial<BoardNodeProps> = {},
) {
  const data: BoardNodeType["data"] = {
    boardId: "b1",
    title: "Studio",
    slug: "studio",
    colour: "teal",
    projectCount: 2,
    imageUrl: null,
    active: false,
    // The `boards.image_opacity` column default.
    imageOpacity: 0.25,
    ...over,
  };

  const props = {
    id: "board:b1",
    type: "board",
    data,
    selected: false,
    dragging: false,
    isConnectable: true,
    zIndex: 0,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
    deletable: false,
    draggable: true,
    selectable: true,
    ...extra,
  } as unknown as BoardNodeProps;

  return render(
    <ReactFlowProvider>
      <BoardNode {...(props as NodeProps<BoardNodeType> & BoardNodeProps)} />
    </ReactFlowProvider>,
  );
}

describe("BoardNode", () => {
  it("shows the title and the number of projects it groups", () => {
    renderBoard({ projectCount: 2 });

    expect(screen.getByText("Studio")).toBeInTheDocument();
    expect(screen.getByTestId("board-node-count")).toHaveTextContent("2 projetos");
  });
});

// The card is its own drop target, exactly like a cloud: a membership wire released
// anywhere on it joins *this* board, never the neighbouring one whose rim dot sat nearer.
describe("BoardNode — the drop box", () => {
  it("renders a full-size invisible target handle", () => {
    const { container } = renderBoard();

    const drop = container.querySelector(".board-node__drop");
    expect(drop).not.toBeNull();
    expect(drop).toHaveAttribute("data-handleid", NODE_DROP_HANDLE);
    expect(drop).toHaveClass("target");
    expect(drop).not.toHaveClass("source");
  });

  it("keeps it out of the hit test until a wire is in flight", () => {
    const { container } = renderBoard();

    // `connectionindicator` is what React Flow gives `pointer-events: all`; the drop box only
    // earns it mid-connection, so a click on the card still drags it or toggles the focus.
    expect(container.querySelector(".board-node__drop")).not.toHaveClass("connectionindicator");
    expect(container.querySelector(".board-node__handle.source")).toHaveClass(
      "connectionindicator",
    );
  });

  // A card is wired from any side, with the same four handles a cloud has.
  it("renders a rim handle on each of the four sides a membership drag can start from", () => {
    const { container } = renderBoard();

    const handles = [...container.querySelectorAll(".board-node__handle")];
    expect(handles.map((el) => el.getAttribute("data-handleid"))).toEqual(
      NODE_RIM_HANDLES.map((handle) => handle.id),
    );
    expect(handles.map((el) => el.getAttribute("data-handleid"))).toEqual(
      expect.arrayContaining([BOARD_TARGET_HANDLE, BOARD_SOURCE_HANDLE]),
    );
    expect(
      handles.map((el) =>
        ["left", "top", "right", "bottom"].find((side) =>
          el.classList.contains(`react-flow__handle-${side}`),
        ),
      ),
    ).toEqual(["left", "top", "right", "bottom"]);
    for (const handle of handles) expect(handle).toHaveClass("connectionindicator");
  });
});

// The card's half of the per-node paint work: an image dial, a manual size and the
// paused state (which is a class `graph-to-flow.ts` puts on the node, not anything in here).
describe("BoardNode — node style", () => {
  it("publishes the image opacity as a custom property", () => {
    renderBoard({ imageUrl: "https://example.test/b.webp", imageOpacity: 0.85 });

    expect(
      screen.getByTestId("board-node").style.getPropertyValue("--board-node-image-opacity"),
    ).toBe("0.85");
  });

  it("hides the project-count line when the board groups nothing", () => {
    renderBoard({ projectCount: 0 });

    expect(screen.queryByTestId("board-node-count")).not.toBeInTheDocument();
    // The number is still announced: the card's own label carries it.
    expect(screen.getByTestId("board-node")).toHaveAttribute(
      "aria-label",
      "Quadro Studio, 0 projetos",
    );
  });

  it("renders resize handles only while selected and only with a handler", () => {
    const onResize = vi.fn();

    const resting = renderBoard({}, { onResize });
    expect(resting.container.querySelector(".react-flow__resize-control")).toBeNull();
    resting.unmount();

    const handlerless = renderBoard({}, { selected: true });
    expect(handlerless.container.querySelector(".react-flow__resize-control")).toBeNull();
    handlerless.unmount();

    const selected = renderBoard({}, { selected: true, onResize });
    expect(selected.container.querySelector(".react-flow__resize-control")).not.toBeNull();
  });

  // The card fills its React Flow wrapper, whose size `graph-to-flow.ts` declares (240×140, or
  // the owner's `node_width`/`node_height`). An inline size here would fight a live resize drag.
  it("declares no size of its own", () => {
    renderBoard();

    const card = screen.getByTestId("board-node");
    expect(card.style.width).toBe("");
    expect(card.style.height).toBe("");
  });
});
