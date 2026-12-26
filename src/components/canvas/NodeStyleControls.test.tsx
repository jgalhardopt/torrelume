import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `NodeStyleControls`, the per-node paint panel the project dashboard and `BoardDialog`
 * both mount.
 *
 * The two server actions are mocked: what is being tested is the *shape of the patch* each
 * control sends (project and board spell the same three decisions with different column names),
 * that the preview is local and immediate, and that a rejected write puts the control back where
 * the row says it should be.
 */
const updateProjectNodeStyle = vi.fn();
const updateBoardNodeStyle = vi.fn();

vi.mock("@/actions/projects", () => ({ updateProjectNodeStyle }));
vi.mock("@/actions/boards", () => ({ updateBoardNodeStyle }));

const { NodeStyleControls } = await import("./NodeStyleControls");

const PROJECT = "11111111-1111-4111-8111-111111111111";
const BOARD = "55555555-5555-4555-8555-555555555551";

beforeEach(() => {
  vi.clearAllMocks();
  updateProjectNodeStyle.mockResolvedValue({ ok: true });
  updateBoardNodeStyle.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("NodeStyleControls — the status toggle", () => {
  it("shows which state is in force and writes the other one", async () => {
    const user = userEvent.setup();
    render(
      <NodeStyleControls
        kind="project"
        id={PROJECT}
        status="active"
        coverOpacity={0.25}
        hasSizeOverride={false}
        hasCover={false}
      />,
    );

    expect(screen.getByTestId("node-style-status-active")).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByTestId("node-style-status-paused"));

    expect(updateProjectNodeStyle).toHaveBeenCalledWith(PROJECT, { status: "paused" });
    // Optimistic: the toggle flips before the round trip, so the panel never feels laggy.
    expect(screen.getByTestId("node-style-status-paused")).toHaveAttribute("aria-pressed", "true");
  });

  it("uses the board's column names for the same three decisions", async () => {
    const user = userEvent.setup();
    render(
      <NodeStyleControls
        kind="board"
        id={BOARD}
        status="paused"
        coverOpacity={0.25}
        hasSizeOverride
        hasCover={false}
      />,
    );

    await user.click(screen.getByTestId("node-style-status-active"));
    expect(updateBoardNodeStyle).toHaveBeenCalledWith(BOARD, { status: "active" });

    await user.click(screen.getByTestId("node-style-reset-size"));
    expect(updateBoardNodeStyle).toHaveBeenCalledWith(BOARD, {
      node_width: null,
      node_height: null,
    });
  });

  it("reverts and reports when the write is refused", async () => {
    const user = userEvent.setup();
    updateProjectNodeStyle.mockResolvedValue({
      ok: false,
      error: { code: "not_found", message: "Projeto não encontrado." },
    });

    render(
      <NodeStyleControls
        kind="project"
        id={PROJECT}
        status="active"
        coverOpacity={0.25}
        hasSizeOverride={false}
        hasCover={false}
      />,
    );

    await user.click(screen.getByTestId("node-style-status-paused"));

    await waitFor(() => {
      expect(screen.getByTestId("node-style-error")).toHaveTextContent("Projeto não encontrado.");
    });
    expect(screen.getByTestId("node-style-status-active")).toHaveAttribute("aria-pressed", "true");
  });

  // `archived` is not one of the two live values; the toggle reads it as "active" rather than
  // inventing a third segment for a state that is not on the canvas at all.
  it("reads an archived project as active", () => {
    render(
      <NodeStyleControls
        kind="project"
        id={PROJECT}
        status="archived"
        coverOpacity={0.25}
        hasSizeOverride={false}
        hasCover={false}
      />,
    );

    expect(screen.getByTestId("node-style-status-active")).toHaveAttribute("aria-pressed", "true");
  });
});

describe("NodeStyleControls — the cover dial", () => {
  it("is not offered on a node with no cover", () => {
    render(
      <NodeStyleControls
        kind="project"
        id={PROJECT}
        status="active"
        coverOpacity={0.25}
        hasSizeOverride={false}
        hasCover={false}
      />,
    );

    expect(screen.queryByTestId("node-style-opacity")).not.toBeInTheDocument();
  });

  it("shows the stored value as a percentage and previews a drag immediately", () => {
    render(
      <NodeStyleControls
        kind="project"
        id={PROJECT}
        status="active"
        coverOpacity={0.4}
        hasSizeOverride={false}
        hasCover
      />,
    );

    const slider = screen.getByTestId("node-style-opacity");
    expect(slider).toHaveValue("40");
    expect(screen.getByText(/Opacidade da capa 40%/)).toBeInTheDocument();
  });

  // A dimmer, not a form field: the thumb previews on every input event and one write lands
  // 250 ms after it stops, so dragging it is one statement rather than sixty.
  it("debounces the write and sends the percentage back as a 0–1 opacity", async () => {
    vi.useFakeTimers();
    render(
      <NodeStyleControls
        kind="project"
        id={PROJECT}
        status="active"
        coverOpacity={0.25}
        hasSizeOverride={false}
        hasCover
      />,
    );

    const slider = screen.getByTestId("node-style-opacity");
    // `fireEvent.change` goes through React's value tracker; assigning `.value` by hand does not,
    // and React would swallow the event as "nothing changed".
    for (const value of ["40", "55", "70"]) fireEvent.change(slider, { target: { value } });

    expect(updateProjectNodeStyle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300);

    expect(updateProjectNodeStyle).toHaveBeenCalledTimes(1);
    expect(updateProjectNodeStyle).toHaveBeenCalledWith(PROJECT, { cover_opacity: 0.7 });
  });

  it("drops a pending write when the panel closes before it fires", () => {
    vi.useFakeTimers();
    const view = render(
      <NodeStyleControls
        kind="board"
        id={BOARD}
        status="active"
        coverOpacity={0.25}
        hasSizeOverride={false}
        hasCover
      />,
    );

    fireEvent.change(screen.getByTestId("node-style-opacity"), { target: { value: "90" } });

    view.unmount();
    vi.advanceTimersByTime(1000);

    expect(updateBoardNodeStyle).not.toHaveBeenCalled();
  });
});

describe("NodeStyleControls — the size reset", () => {
  it("is only offered when a manual size is stored", () => {
    const view = render(
      <NodeStyleControls
        kind="project"
        id={PROJECT}
        status="active"
        coverOpacity={0.25}
        hasSizeOverride={false}
        hasCover={false}
      />,
    );
    expect(screen.queryByTestId("node-style-reset-size")).not.toBeInTheDocument();
    view.unmount();

    render(
      <NodeStyleControls
        kind="project"
        id={PROJECT}
        status="active"
        coverOpacity={0.25}
        hasSizeOverride
        hasCover={false}
      />,
    );
    expect(screen.getByTestId("node-style-reset-size")).toBeInTheDocument();
  });

  it("clears the override with an explicit null, which is what 'automatic' means", async () => {
    const user = userEvent.setup();
    render(
      <NodeStyleControls
        kind="project"
        id={PROJECT}
        status="active"
        coverOpacity={0.25}
        hasSizeOverride
        hasCover={false}
      />,
    );

    await user.click(screen.getByTestId("node-style-reset-size"));

    expect(updateProjectNodeStyle).toHaveBeenCalledWith(PROJECT, { node_size: null });
  });
});
