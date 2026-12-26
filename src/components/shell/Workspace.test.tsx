import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSnapshot } from "@/lib/data/fixtures";

let currentParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => currentParams,
}));

// `CanvasView` mounts React Flow, which needs a `ResizeObserver` jsdom does not provide; the
// wiring this test cares about (top-bar actions) does not depend on the canvas actually
// rendering, so it is stubbed the way `MasterList` already stays unmounted off-view.
vi.mock("@/components/canvas/CanvasView", () => ({
  CanvasView: () => <div data-testid="canvas-view-stub" />,
}));

// `useLiveGraph` opens a real Supabase Realtime channel; the wiring test only needs the
// server-rendered snapshot passed straight through.
vi.mock("@/hooks/useLiveGraph", () => ({
  useLiveGraph: (initial: unknown) => ({ snapshot: initial, status: "live" }),
}));

const { Workspace } = await import("./Workspace");

function renderWorkspace(search = "") {
  currentParams = new URLSearchParams(search);
  return render(<Workspace initial={makeSnapshot({})} />);
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Workspace — top-bar actions", () => {
  it("renders the inbox and new-project buttons in the top bar", () => {
    renderWorkspace();

    expect(screen.getByTestId("inbox-button")).toBeInTheDocument();
    // Inside the "Novo" menu, mounted while closed so its dialog can outlive it.
    expect(screen.getByTestId("new-project-button")).toBeInTheDocument();
  });

  // One h1 per page, and the skip link's target.
  it("names the view in an h1 and opens with the skip link", () => {
    renderWorkspace("view=list");
    expect(screen.getByRole("heading", { level: 1, name: "Lista" })).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveAttribute("id", "conteudo");
    expect(screen.getByTestId("skip-link")).toHaveAttribute("href", "#conteudo");
  });

  it("closes the page column with the phone tab bar", () => {
    renderWorkspace();

    expect(screen.getByTestId("tab-bar")).toBeInTheDocument();
  });
});
