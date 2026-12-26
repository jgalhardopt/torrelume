import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connection, Edge, ReactFlowProps } from "@xyflow/react";
import {
  boardId,
  makeBoard,
  makeBoardProject,
  makeEdge,
  makeProject,
  makeSnapshot,
} from "@/lib/data/fixtures";
import type { CanvasNodeType } from "./graph-to-flow";
import { boardEdgeId, boardNodeId } from "./graph-to-flow";

/**
 * `CanvasView`'s two membership handlers, with every Server Action mocked.
 *
 * React Flow is stubbed rather than rendered: the gesture itself (pointer down on a 24 px handle,
 * drag, release within `connectionRadius`) needs a measured flow in a real browser and is covered
 * by `e2e/admin-flow.spec.ts`. What is worth asserting here is everything that happens *after*
 * React Flow reports the drop — which action runs, with which arguments, what the edge list looks
 * like while the write is in flight, and what is left on screen when the write is refused. The
 * stub hands those props straight back, so each one can be called directly.
 */
const captured = vi.hoisted(() => ({
  props: null as ReactFlowProps<CanvasNodeType, Edge> | null,
}));

vi.mock("@xyflow/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@xyflow/react")>();
  return {
    ...actual,
    ReactFlow: (props: ReactFlowProps<CanvasNodeType, Edge>) => {
      captured.props = props;
      return <div data-testid="flow-stub" />;
    },
    Background: () => null,
    Controls: () => null,
    MiniMap: () => null,
  };
});

const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

// The URL is rewritten with `history.replaceState` (no RSC refetch); the assertions below keep
// reading the same `(url, { scroll: false })` shape.
vi.mock("@/lib/url/replace-url", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/url/replace-url")>()),
  replaceUrl: (url: string) => replace(url, { scroll: false }),
}));

const addProjectToBoard = vi.fn();
const removeProjectFromBoard = vi.fn();
const updateBoardLink = vi.fn();
/** The two writers behind a corner drag. */
const updateBoardNodeStyle = vi.fn();
vi.mock("@/actions/boards", () => ({
  addProjectToBoard: (...args: [string, string]) => addProjectToBoard(...args),
  removeProjectFromBoard: (...args: [string, string]) => removeProjectFromBoard(...args),
  updateBoardLink: (...args: [string, string, unknown]) => updateBoardLink(...args),
  updateBoardPosition: vi.fn(async () => ({ ok: true })),
  updateBoardNodeStyle: (...args: [string, unknown]) => updateBoardNodeStyle(...args),
  // `BoardDialog` mounts `NodeStyleControls`, which imports the rest of this module.
  updateBoard: vi.fn(async () => ({ ok: true })),
  setBoardProjects: vi.fn(async () => ({ ok: true })),
  deleteBoard: vi.fn(async () => ({ ok: true })),
  removeBoardImage: vi.fn(async () => ({ ok: true })),
  commitBoardImage: vi.fn(async () => ({ ok: true })),
  createBoardImageUploadUrls: vi.fn(async () => ({ ok: true })),
}));

const createEdge = vi.fn();
const deleteEdge = vi.fn();
const updateEdge = vi.fn();
const updateProjectNodeStyle = vi.fn();
vi.mock("@/actions/projects", () => ({
  createEdge: (...args: [string, string]) => createEdge(...args),
  deleteEdge: (...args: [string]) => deleteEdge(...args),
  updateEdge: (...args: [string, unknown]) => updateEdge(...args),
  updateProjectPosition: vi.fn(async () => ({ ok: true })),
  updateProjectNodeStyle: (...args: [string, unknown]) => updateProjectNodeStyle(...args),
}));

vi.mock("@/actions/tags", () => ({ updateTagPosition: vi.fn(async () => ({ ok: true })) }));

const { CanvasView } = await import("./CanvasView");

const BOARD = boardId(1);
const PROJECT = "11111111-1111-4111-8111-11111111111a";

const snapshot = (linked: boolean) =>
  makeSnapshot({
    projects: [makeProject({ id: PROJECT, name: "Hotel" })],
    boards: [makeBoard({ id: BOARD, slug: "studio", title: "Studio" })],
    boardProjects: linked ? [makeBoardProject(BOARD, PROJECT)] : [],
  });

const flow = (): ReactFlowProps<CanvasNodeType, Edge> => {
  if (captured.props === null) throw new Error("ReactFlow was never rendered");
  return captured.props;
};

const edgeIds = (): string[] => (flow().edges ?? []).map((edge) => edge.id);

const drop = (over: Partial<Connection> = {}): Connection => ({
  source: boardNodeId(BOARD),
  target: PROJECT,
  sourceHandle: "out",
  targetHandle: "in",
  ...over,
});

const MEMBERSHIP = boardEdgeId(BOARD, PROJECT);

beforeEach(() => {
  captured.props = null;
  addProjectToBoard.mockReset().mockResolvedValue({ ok: true });
  removeProjectFromBoard.mockReset().mockResolvedValue({ ok: true });
  createEdge.mockReset().mockResolvedValue({ ok: true, id: "e1" });
  deleteEdge.mockReset().mockResolvedValue({ ok: true });
  updateEdge.mockReset().mockResolvedValue({ ok: true });
  updateBoardLink.mockReset().mockResolvedValue({ ok: true });
  updateProjectNodeStyle.mockReset().mockResolvedValue({ ok: true });
  updateBoardNodeStyle.mockReset().mockResolvedValue({ ok: true });
});

describe("CanvasView — linking a board to a project by dragging", () => {
  it("writes the membership and draws the edge before the server answers", async () => {
    render(<CanvasView snapshot={snapshot(false)} />);
    expect(edgeIds()).not.toContain(MEMBERSHIP);

    await act(async () => {
      flow().onConnect?.(drop());
    });

    expect(addProjectToBoard).toHaveBeenCalledExactlyOnceWith(BOARD, PROJECT);
    // The reducer confirms it over Realtime moments later; until then this is the optimistic one.
    expect(edgeIds()).toContain(MEMBERSHIP);
    expect(screen.queryByTestId("canvas-error")).not.toBeInTheDocument();
  });

  it("normalises a wire dragged the other way, from the cloud onto the card", async () => {
    render(<CanvasView snapshot={snapshot(false)} />);

    await act(async () => {
      flow().onConnect?.(drop({ source: PROJECT, target: boardNodeId(BOARD) }));
    });

    expect(addProjectToBoard).toHaveBeenCalledExactlyOnceWith(BOARD, PROJECT);
  });

  it("takes the optimistic edge away again and shows the failure when the write is refused", async () => {
    addProjectToBoard.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "Falhou." },
    });

    render(<CanvasView snapshot={snapshot(false)} />);

    await act(async () => {
      flow().onConnect?.(drop());
    });

    expect(edgeIds()).not.toContain(MEMBERSHIP);
    expect(screen.getByTestId("canvas-error")).toHaveTextContent("Falhou.");
  });

  it("says the project is already there instead of writing a duplicate", async () => {
    render(<CanvasView snapshot={snapshot(true)} />);

    await act(async () => {
      flow().onConnect?.(drop());
    });

    expect(addProjectToBoard).not.toHaveBeenCalled();
    expect(screen.getByTestId("canvas-notice")).toHaveTextContent("já pertence ao quadro");
    expect(screen.queryByTestId("canvas-error")).not.toBeInTheDocument();
  });

  it("still creates a project edge when neither end is a board", async () => {
    render(<CanvasView snapshot={snapshot(false)} />);

    await act(async () => {
      flow().onConnect?.(drop({ source: "p1", target: "p2" }));
    });

    expect(createEdge).toHaveBeenCalledExactlyOnceWith("p1", "p2");
    expect(addProjectToBoard).not.toHaveBeenCalled();
  });
});

describe("CanvasView — cutting a membership edge", () => {
  const membershipEdge = { id: MEMBERSHIP } as Edge;

  it("removes the project from the board and hides the edge at once", async () => {
    render(<CanvasView snapshot={snapshot(true)} />);
    expect(edgeIds()).toContain(MEMBERSHIP);

    await act(async () => {
      flow().onEdgesDelete?.([membershipEdge]);
    });

    expect(removeProjectFromBoard).toHaveBeenCalledExactlyOnceWith(BOARD, PROJECT);
    expect(deleteEdge).not.toHaveBeenCalled();
    expect(edgeIds()).not.toContain(MEMBERSHIP);
  });

  it("puts the edge back, with the failure chip, when the delete is refused", async () => {
    removeProjectFromBoard.mockResolvedValue({
      ok: false,
      error: { code: "unauthorized", message: "Sessão necessária." },
    });

    render(<CanvasView snapshot={snapshot(true)} />);

    await act(async () => {
      flow().onEdgesDelete?.([membershipEdge]);
    });

    // React Flow removed it from its own store; the snapshot is what puts it back on screen.
    expect(edgeIds()).toContain(MEMBERSHIP);
    expect(screen.getByTestId("canvas-error")).toHaveTextContent("Sessão necessária.");
  });

  it("routes a project edge to `deleteEdge` and a membership to the board action", async () => {
    render(<CanvasView snapshot={snapshot(true)} />);

    await act(async () => {
      flow().onEdgesDelete?.([{ id: "edge-uuid" } as Edge, membershipEdge]);
    });

    expect(deleteEdge).toHaveBeenCalledExactlyOnceWith("edge-uuid");
    expect(removeProjectFromBoard).toHaveBeenCalledExactlyOnceWith(BOARD, PROJECT);
  });
});

/* -------------------------------------------------------------------------- */
/* The edge editor                                                    */
/* -------------------------------------------------------------------------- */

const EDGE = "33333333-3333-4333-8333-333333333333";
const OTHER = "11111111-1111-4111-8111-11111111111b";

const edgeSnapshot = () =>
  makeSnapshot({
    projects: [
      makeProject({ id: PROJECT, name: "Hotel" }),
      makeProject({ id: OTHER, name: "Spa" }),
    ],
    edges: [makeEdge({ id: EDGE, source_id: PROJECT, target_id: OTHER })],
    boards: [makeBoard({ id: BOARD, slug: "studio", title: "Studio" })],
    boardProjects: [makeBoardProject(BOARD, PROJECT)],
  });

const projectEdge = (): Edge => ({ id: EDGE, source: PROJECT, target: OTHER });

const openEditor = async (edge: Edge): Promise<void> => {
  await act(async () => {
    flow().onEdgeDoubleClick?.(new MouseEvent("dblclick") as never, edge);
  });
};

const edgeById = (id: string): Edge | undefined => (flow().edges ?? []).find((e) => e.id === id);

describe("CanvasView — editing a line", () => {
  it("double-clicking a project edge opens the editor on that line", async () => {
    render(<CanvasView snapshot={edgeSnapshot()} />);
    expect(screen.queryByTestId("edge-editor")).not.toBeInTheDocument();

    await openEditor(projectEdge());

    expect(await screen.findByTestId("edge-editor")).toBeInTheDocument();
    // A project edge picks its type; a board spoke does not.
    expect(screen.getByText("Tipo")).toBeInTheDocument();
  });

  it("double-clicking a board spoke opens the same editor without the type field", async () => {
    render(<CanvasView snapshot={edgeSnapshot()} />);

    await openEditor({ id: MEMBERSHIP, source: boardNodeId(BOARD), target: PROJECT });

    expect(await screen.findByTestId("edge-editor")).toBeInTheDocument();
    expect(screen.queryByText("Tipo")).not.toBeInTheDocument();
  });

  it("Enter with exactly one edge selected opens its editor; Delete still cuts", async () => {
    render(<CanvasView snapshot={edgeSnapshot()} />);

    await act(async () => {
      flow().onEdgesChange?.([{ id: EDGE, type: "select", selected: true }]);
    });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    });

    expect(await screen.findByTestId("edge-editor")).toBeInTheDocument();
    expect(deleteEdge).not.toHaveBeenCalled();
  });

  it("saves through updateEdge and previews the new look until the snapshot catches up", async () => {
    const user = userEvent.setup();
    render(<CanvasView snapshot={edgeSnapshot()} />);
    await openEditor(projectEdge());
    await screen.findByTestId("edge-editor");

    await user.type(screen.getByLabelText("Texto"), "fornece");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(updateEdge).toHaveBeenCalledExactlyOnceWith(EDGE, {
      kind: "relates_to",
      label: "fornece",
      style: {},
    });
    // The panel closes and the optimistic label is already on the wire.
    expect(screen.queryByTestId("edge-editor")).not.toBeInTheDocument();
    expect(edgeById(EDGE)?.label).toBe("fornece");
  });

  it("a board spoke saves through updateBoardLink, with no kind", async () => {
    const user = userEvent.setup();
    render(<CanvasView snapshot={edgeSnapshot()} />);
    await openEditor({ id: MEMBERSHIP, source: boardNodeId(BOARD), target: PROJECT });
    await screen.findByTestId("edge-editor");

    await user.type(screen.getByLabelText("Texto"), "agrupa");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(updateBoardLink).toHaveBeenCalledExactlyOnceWith(BOARD, PROJECT, {
      label: "agrupa",
      style: {},
    });
    expect(edgeById(MEMBERSHIP)?.label).toBe("agrupa");
  });

  it("a refused write drops the preview and says so", async () => {
    updateEdge.mockResolvedValue({
      ok: false,
      error: { code: "validation_failed", message: "Já existe uma ligação deste tipo." },
    });
    const user = userEvent.setup();
    render(<CanvasView snapshot={edgeSnapshot()} />);
    await openEditor(projectEdge());
    await screen.findByTestId("edge-editor");

    await user.type(screen.getByLabelText("Texto"), "fornece");
    await act(async () => {
      await user.click(screen.getByRole("button", { name: "Guardar" }));
    });

    expect(await screen.findByTestId("canvas-error")).toHaveTextContent("Já existe uma ligação");
    expect(edgeById(EDGE)?.label).toBeUndefined();
  });

  it("Cancel throws the preview away", async () => {
    const user = userEvent.setup();
    render(<CanvasView snapshot={edgeSnapshot()} />);
    await openEditor(projectEdge());
    await screen.findByTestId("edge-editor");

    await user.type(screen.getByLabelText("Texto"), "fornece");
    expect(edgeById(EDGE)?.label).toBe("fornece");

    await user.click(screen.getByRole("button", { name: "Cancelar" }));

    expect(screen.queryByTestId("edge-editor")).not.toBeInTheDocument();
    expect(edgeById(EDGE)?.label).toBeUndefined();
    expect(updateEdge).not.toHaveBeenCalled();
  });

  it("'Cortar' in the panel goes through the very same cut path as the Delete key", async () => {
    const user = userEvent.setup();
    render(<CanvasView snapshot={edgeSnapshot()} />);
    await openEditor(projectEdge());
    await screen.findByTestId("edge-editor");

    await act(async () => {
      await user.click(screen.getByRole("button", { name: "Cortar" }));
    });

    expect(deleteEdge).toHaveBeenCalledExactlyOnceWith(EDGE);
    expect(edgeById(EDGE)).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- */
/* Resizing a node                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The gesture itself (pointer down on a corner handle, drag, release) needs a measured flow in a
 * real browser, so what is asserted here is the half `CanvasView` owns: the handler it hands to
 * each node type, the optimistic size it paints while the write is in flight, the debounce that
 * makes a drag one statement, and the snap-back when the write is refused.
 */
const nodeTypeProps = (type: "cloud" | "board"): Record<string, unknown> => {
  const factory = flow().nodeTypes?.[type] as unknown as (props: Record<string, unknown>) => {
    props: Record<string, unknown>;
  };
  return factory({}).props;
};

const sizeOf = (id: string): number | undefined =>
  (flow().nodes ?? []).find((node) => node.id === id)?.width;

describe("CanvasView — the manual size override", () => {
  it("paints the new size at once and writes it once the drag settles", async () => {
    vi.useFakeTimers();
    try {
      render(<CanvasView snapshot={snapshot(false)} />);

      const onResize = nodeTypeProps("cloud").onResize as (id: string, size: number) => void;

      // 160 px is docs/03 §3's base: a project with nothing open.
      expect(sizeOf(PROJECT)).toBe(160);

      await act(async () => {
        onResize(PROJECT, 300);
        onResize(PROJECT, 420);
      });

      // Optimistic, and before any write: the cloud must not snap back mid round trip.
      expect(sizeOf(PROJECT)).toBe(420);
      expect(updateProjectNodeStyle).not.toHaveBeenCalled();

      await act(async () => {
        vi.advanceTimersByTime(400);
      });

      // One statement for the whole drag, carrying the size it ended on.
      expect(updateProjectNodeStyle).toHaveBeenCalledExactlyOnceWith(PROJECT, { node_size: 420 });
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops the optimistic size and reports when the write is refused", async () => {
    vi.useFakeTimers();
    try {
      updateProjectNodeStyle.mockResolvedValue({
        ok: false,
        error: { code: "not_found", message: "Projeto não encontrado." },
      });
      render(<CanvasView snapshot={snapshot(false)} />);

      const onResize = nodeTypeProps("cloud").onResize as (id: string, size: number) => void;
      await act(async () => {
        onResize(PROJECT, 420);
      });
      await act(async () => {
        vi.advanceTimersByTime(400);
      });

      expect(sizeOf(PROJECT)).toBe(160);
      expect(screen.getByText("Projeto não encontrado.")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends a board card's two sides together", async () => {
    vi.useFakeTimers();
    try {
      render(<CanvasView snapshot={snapshot(false)} />);

      const onResize = nodeTypeProps("board").onResize as (
        id: string,
        size: { width: number; height: number },
      ) => void;

      await act(async () => {
        onResize(BOARD, { width: 420, height: 260 });
      });

      expect(sizeOf(boardNodeId(BOARD))).toBe(420);

      await act(async () => {
        vi.advanceTimersByTime(400);
      });

      expect(updateBoardNodeStyle).toHaveBeenCalledExactlyOnceWith(BOARD, {
        node_width: 420,
        node_height: 260,
      });
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * Edges were one invisible tab stop each; the graph must only expose nodes
 * (they stay keyboardable and `canvas.css` gives them a focus ring).
 */
describe("CanvasView — keyboard tab stops", () => {
  it("keeps the edges out of the tab order", () => {
    render(<CanvasView snapshot={snapshot(false)} />);

    expect(flow().edgesFocusable).toBe(false);
  });
});
