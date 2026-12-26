import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ReactFlowProvider, type NodeProps } from "@xyflow/react";
import type { ProjectStats } from "@/lib/data/types";
import { CanvasClockContext } from "./clock";
import { CloudNode, type CloudNodeProps } from "./CloudNode";
import {
  CLOUD_SOURCE_HANDLE,
  CLOUD_TARGET_HANDLE,
  NODE_DROP_HANDLE,
  NODE_RIM_HANDLES,
  type CloudNodeType,
} from "./graph-to-flow";

const stats = (over: Partial<ProjectStats> = {}): ProjectStats => ({
  project_id: "p1",
  pending_count: 0,
  hitl_count: 0,
  ai_working_count: 0,
  highest_priority: null,
  nearest_deadline: null,
  done_count: 0,
  archived_count: 0,
  ...over,
});

const NOW = Date.parse("2026-09-16T12:00:00Z");

type CloudDataInput = Omit<CloudNodeType["data"], "coverThumbUrl" | "coverOpacity"> &
  Partial<Pick<CloudNodeType["data"], "coverThumbUrl" | "coverOpacity">>;

function renderCloud(
  input: CloudDataInput,
  options: { selected?: boolean; now?: number | null; onResize?: CloudNodeProps["onResize"] } = {},
) {
  // The column default, so every test that does not care about the cover dial reads
  // the same node the migration describes.
  const data: CloudNodeType["data"] = { coverThumbUrl: null, coverOpacity: 0.25, ...input };
  const props = {
    id: "p1",
    type: "cloud",
    data,
    selected: options.selected ?? false,
    dragging: false,
    isConnectable: true,
    zIndex: 0,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
    deletable: false,
    draggable: true,
    selectable: true,
    onResize: options.onResize,
  } as unknown as CloudNodeProps;

  return render(
    <ReactFlowProvider>
      <CanvasClockContext value={options.now === undefined ? NOW : options.now}>
        <CloudNode {...(props as NodeProps<CloudNodeType> & CloudNodeProps)} />
      </CanvasClockContext>
    </ReactFlowProvider>,
  );
}

describe("CloudNode — docs/03 §3", () => {
  it("shows the project name, summary and counts", () => {
    renderCloud({
      name: "Example Studio",
      summary: "Operação central",
      stats: stats({ pending_count: 4, done_count: 7, highest_priority: "medium" }),
    });

    expect(screen.getByText("Example Studio")).toBeInTheDocument();
    expect(screen.getByText("Operação central")).toBeInTheDocument();
    expect(screen.getByTestId("cloud-pending")).toHaveTextContent("4 abertas");
    expect(screen.getByText("7 feitas")).toBeInTheDocument();
  });

  // The size moved *out* of this component. `graph-to-flow.ts` declares it on the node
  // (docs/03 §3's ramp, or the owner's `node_size`), React Flow sizes the wrapper from that, and
  // the card fills the wrapper. Anything inline here would fight a live `<NodeResizer>` drag.
  it("declares no size of its own, so a resize drag can repaint it live", () => {
    renderCloud({
      name: "P",
      summary: null,
      stats: stats({ pending_count: 10, highest_priority: "low" }),
    });

    const node = screen.getByTestId("cloud-node");
    expect(node.style.width).toBe("");
    expect(node.style.height).toBe("");
  });

  // `projects.cover_opacity`, as one custom property `canvas.css` reads.
  it("publishes the cover opacity as a custom property", () => {
    renderCloud({ name: "P", summary: null, stats: stats(), coverOpacity: 0.7 });

    expect(screen.getByTestId("cloud-node").style.getPropertyValue("--cloud-cover-opacity")).toBe(
      "0.7",
    );
  });

  // The line used to read "0 abertas · 0 feitas" on every idle cloud — noise on the one node
  // whose emptiness is already obvious.
  it("hides the counts line when nothing is open and nothing is done", () => {
    renderCloud({ name: "P", summary: null, stats: stats() });

    expect(screen.queryByTestId("cloud-counts")).not.toBeInTheDocument();
  });

  it("shows the counts line as soon as either count is non-zero", () => {
    renderCloud({ name: "P", summary: null, stats: stats({ done_count: 3 }) });

    expect(screen.getByTestId("cloud-counts")).toHaveTextContent("3 feitas");
  });

  // The resizer is the *only* way to set a manual size, and it is only offered on the
  // selected node, the pattern `RegionNode` set.
  it("renders resize handles only while selected and only with a handler", () => {
    const onResize = vi.fn();

    const resting = renderCloud({ name: "P", summary: null, stats: stats() }, { onResize });
    expect(resting.container.querySelector(".react-flow__resize-control")).toBeNull();
    resting.unmount();

    const handlerless = renderCloud(
      { name: "P", summary: null, stats: stats() },
      {
        selected: true,
      },
    );
    expect(handlerless.container.querySelector(".react-flow__resize-control")).toBeNull();
    handlerless.unmount();

    const selected = renderCloud(
      { name: "P", summary: null, stats: stats() },
      { selected: true, onResize },
    );
    expect(selected.container.querySelector(".react-flow__resize-control")).not.toBeNull();
  });

  it("wears the pulse class of its most urgent open task, on the glow layer only", () => {
    const { container } = renderCloud({
      name: "P",
      summary: null,
      stats: stats({ pending_count: 2, highest_priority: "high" }),
    });

    expect(container.querySelector(".cloud__glow")).toHaveClass("pulse-high");
    expect(screen.getByTestId("cloud-node").className).not.toContain("pulse-");
  });

  it("has no pulse and the idle tone when nothing is open", () => {
    const { container } = renderCloud({ name: "P", summary: null, stats: stats() });

    expect(screen.getByTestId("cloud-node")).toHaveAttribute("data-tone", "idle");
    expect(container.querySelector(".cloud__glow")?.className).toBe("cloud__glow");
  });

  it("badges HITL in terracotta and forces the urgent tone", () => {
    renderCloud({
      name: "P",
      summary: null,
      stats: stats({ pending_count: 5, highest_priority: "low", hitl_count: 2 }),
    });

    expect(screen.getByTestId("cloud-hitl")).toHaveTextContent("HITL 2");
    expect(screen.getByTestId("cloud-node")).toHaveAttribute("data-tone", "urgent");
  });

  it("shows the AI ring only while agents are working", () => {
    const { rerender } = renderCloud({ name: "P", summary: null, stats: stats() });
    expect(screen.queryByTestId("cloud-ai")).not.toBeInTheDocument();

    rerender(
      <ReactFlowProvider>
        <CanvasClockContext value={NOW}>
          <CloudNode
            {...({
              id: "p1",
              type: "cloud",
              data: {
                name: "P",
                summary: null,
                stats: stats({ pending_count: 3, highest_priority: "high", ai_working_count: 3 }),
              },
              selected: false,
              dragging: false,
              isConnectable: true,
              zIndex: 0,
              positionAbsoluteX: 0,
              positionAbsoluteY: 0,
            } as unknown as NodeProps<CloudNodeType>)}
          />
        </CanvasClockContext>
      </ReactFlowProvider>,
    );

    expect(screen.getByTestId("cloud-ai")).toHaveTextContent("IA 3");
  });

  it("draws no AI ring while no agent is working", () => {
    const { container } = renderCloud({ name: "P", summary: null, stats: stats() });
    expect(container.querySelector(".cloud__ai-orbit")).not.toBeInTheDocument();
  });

  it("draws a spinning AI ring while agents are working", () => {
    const { container } = renderCloud({
      name: "P",
      summary: null,
      stats: stats({ pending_count: 3, highest_priority: "high", ai_working_count: 2 }),
    });

    const orbit = screen.getByTestId("cloud-ai-orbit");
    expect(orbit).toHaveClass("cloud__ai-orbit--spinning");
    expect(orbit).not.toHaveClass("cloud__ai-orbit--blocked");
    expect(container.querySelector(".cloud__ai-notch")).not.toBeInTheDocument();
  });

  it("marks the ring blocked with a terracotta notch when HITL is also open", () => {
    renderCloud({
      name: "P",
      summary: null,
      stats: stats({
        pending_count: 3,
        highest_priority: "urgent",
        ai_working_count: 1,
        hitl_count: 1,
      }),
    });

    expect(screen.getByTestId("cloud-ai-orbit")).toHaveClass("cloud__ai-orbit--blocked");
    expect(screen.getByTestId("cloud-ai-notch")).toBeInTheDocument();
  });

  it("renders the nearest-deadline chip, and marks it overdue", () => {
    renderCloud({
      name: "P",
      summary: null,
      stats: stats({
        pending_count: 1,
        highest_priority: "high",
        nearest_deadline: "2026-09-16T07:00:00Z",
      }),
    });

    const chip = screen.getByTestId("cloud-deadline");
    expect(chip).toHaveTextContent("atrasado 5 h");
    expect(chip).toHaveClass("cloud__badge--overdue");
  });

  it("draws no deadline chip before the canvas clock has ticked (SSR parity)", () => {
    renderCloud(
      {
        name: "P",
        summary: null,
        stats: stats({
          pending_count: 1,
          highest_priority: "high",
          nearest_deadline: "2026-09-19T16:00:00Z",
        }),
      },
      { now: null },
    );

    expect(screen.queryByTestId("cloud-deadline")).not.toBeInTheDocument();
  });

  // The drop target is the cloud itself. Without this the closest *centre* within
  // `CONNECTION_RADIUS` decided the drop, and at a zoomed-out fit view that was often the
  // neighbour's rim dot rather than the cloud the wire was released on.
  it("renders a full-size invisible target handle a wire can be dropped anywhere on", () => {
    const { container } = renderCloud({ name: "P", summary: null, stats: stats() });

    const drop = container.querySelector(".cloud__drop");
    expect(drop).not.toBeNull();
    expect(drop).toHaveAttribute("data-handleid", NODE_DROP_HANDLE);
    expect(drop).toHaveClass("target");
    expect(drop).not.toHaveClass("source");
  });

  it("keeps the drop box out of the hit test until a wire is in flight", () => {
    const { container } = renderCloud({ name: "P", summary: null, stats: stats() });

    // React Flow only grants `pointer-events: all` through `connectionindicator`, and only to a
    // handle a drag can *start* from while idle. The drop box withholds that, so a click on a
    // cloud still drags the node instead of pulling a wire out of it.
    expect(container.querySelector(".cloud__drop")).not.toHaveClass("connectionindicator");
    expect(container.querySelector(".cloud__handle.source")).toHaveClass("connectionindicator");
  });

  // "all projects and boards should be linkable from all sides".
  it("renders a rim handle on each of the four sides, ids intact, a drag can start from", () => {
    const { container } = renderCloud({ name: "P", summary: null, stats: stats() });

    const handles = [...container.querySelectorAll(".cloud__handle")];
    expect(handles.map((el) => el.getAttribute("data-handleid"))).toEqual(
      NODE_RIM_HANDLES.map((handle) => handle.id),
    );
    expect(handles.map((el) => el.getAttribute("data-handleid"))).toEqual(
      expect.arrayContaining([CLOUD_TARGET_HANDLE, CLOUD_SOURCE_HANDLE]),
    );
    expect(
      handles.map((el) =>
        ["left", "top", "right", "bottom"].find((side) =>
          el.classList.contains(`react-flow__handle-${side}`),
        ),
      ),
    ).toEqual(["left", "top", "right", "bottom"]);
    // Every side is a live grab point, not a passive drop box.
    for (const handle of handles) expect(handle).toHaveClass("connectionindicator");
  });

  it("marks the selected state", () => {
    renderCloud({ name: "P", summary: null, stats: stats() }, { selected: true });
    expect(screen.getByTestId("cloud-node")).toHaveClass("cloud--selected");
  });
});

// `project-covers` is private (`20260916000020_covers_private.sql`), so the node carries a
// signed URL the server minted rather than a path the client could turn into one.
describe("CloudNode — cover", () => {
  const SIGNED =
    "https://project.supabase.co/storage/v1/object/sign/project-covers/projects/p1/cover.thumb.webp?token=abc";

  it("paints the signed cover URL exactly as given, with no cache-buster appended", () => {
    renderCloud({ name: "P", summary: null, stats: stats(), coverThumbUrl: SIGNED });

    const cover = screen.getByTestId("cloud-cover");
    expect(cover).toHaveAttribute("src", SIGNED);
    expect(cover).toHaveAttribute("loading", "lazy");
    expect(cover).toHaveAttribute("alt", "");
  });

  it("renders no image when the project has no cover or signing failed", () => {
    renderCloud({ name: "P", summary: null, stats: stats(), coverThumbUrl: null });
    expect(screen.queryByTestId("cloud-cover")).not.toBeInTheDocument();
  });
});

// Zoomed out past readable, the card is the name alone.
describe("CloudNode overview form", () => {
  it("is the full card at a readable zoom", () => {
    renderCloud({
      name: "Example Studio",
      summary: "Operação central",
      stats: stats({ pending_count: 4, done_count: 7, hitl_count: 1 }),
    });

    const node = screen.getByTestId("cloud-node");
    expect(node).not.toHaveAttribute("data-overview");
    expect(screen.getByText("Operação central")).toBeInTheDocument();
    expect(screen.getByTestId("cloud-counts")).toBeInTheDocument();
  });
});
