import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const replace = vi.fn();
const refresh = vi.fn();
const currentParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh, push: vi.fn() }),
  useSearchParams: () => currentParams,
}));

type CreateRegionArgs = { x: number; y: number; width: number; height: number };

const createRegion = vi.fn<(input: CreateRegionArgs) => Promise<{ ok: true; id: string }>>(
  async () => ({
    ok: true as const,
    id: "new-region-id",
  }),
);

vi.mock("@/actions/regions", () => ({ createRegion }));

const { NewRegionButton } = await import("./NewRegionButton");
const { setViewportCenter } = await import("@/components/projects/viewport-center");

beforeEach(() => {
  vi.clearAllMocks();
  setViewportCenter(0, 0);
});

describe("NewRegionButton", () => {
  it("draws a 480x320 box *centred* on the published viewport centre", async () => {
    setViewportCenter(1000, -500);
    const user = userEvent.setup();

    render(<NewRegionButton />);
    await user.click(screen.getByTestId("new-region-button"));

    // Centred, not corner-anchored: the rectangle has to appear around what the owner is
    // already looking at.
    await waitFor(() =>
      expect(createRegion).toHaveBeenCalledWith({
        x: 1000 - 240,
        y: -500 - 160,
        width: 480,
        height: 320,
      }),
    );
  });

  it("opens the new region's panel through ?region= and refreshes the snapshot", async () => {
    const user = userEvent.setup();

    render(<NewRegionButton />);
    await user.click(screen.getByTestId("new-region-button"));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(replace).toHaveBeenCalledWith("/?region=new-region-id", { scroll: false });
  });

  it("names no title or colour: a region is drawn first and described in the panel", async () => {
    const user = userEvent.setup();

    render(<NewRegionButton />);
    await user.click(screen.getByTestId("new-region-button"));

    await waitFor(() => expect(createRegion).toHaveBeenCalled());
    expect(createRegion.mock.calls[0]?.[0]).not.toHaveProperty("title");
    expect(createRegion.mock.calls[0]?.[0]).not.toHaveProperty("colour");
  });

  it("shows the action's message and opens nothing when the write is refused", async () => {
    createRegion.mockResolvedValueOnce({
      ok: false,
      error: { code: "validation_failed", message: "Região inválida." },
    } as never);
    const user = userEvent.setup();

    render(<NewRegionButton />);
    await user.click(screen.getByTestId("new-region-button"));

    expect(await screen.findByRole("alert")).toHaveTextContent("Região inválida.");
    expect(replace).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
});
