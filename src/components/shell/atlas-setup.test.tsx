import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

const { TopBar } = await import("./TopBar");
const { ShellNav } = await import("./ShellNav");
const { AtlasSetupProvider } = await import("./setup-context");
const { buildPaletteItems, CALL_ATLAS_ITEM } = await import("@/lib/palette/items");

function renderBar(setup: { chat: boolean; voice: boolean }) {
  return render(
    <AtlasSetupProvider value={setup}>
      <ShellNav pathname="/sala">
        <TopBar />
      </ShellNav>
    </AtlasSetupProvider>,
  );
}

/** A stranger's install starts without either; no control may lead to an error. */
describe("the shell without an Atlas", () => {
  it("offers no call and marks Atlas as not set up in the menu", async () => {
    renderBar({ chat: false, voice: false });
    expect(screen.queryByTestId("quick-call")).not.toBeInTheDocument();
    expect(screen.queryByTestId("quick-atlas")).not.toBeInTheDocument();

    await userEvent.click(screen.getByTestId("nav-more"));
    const entry = within(screen.getByTestId("more-menu")).getByTestId("more-atlas");
    expect(entry).toHaveTextContent("Atlas");
    expect(entry).toHaveTextContent("Por configurar");
  });

  it("keeps the chat without the call when only the voice is missing", () => {
    renderBar({ chat: true, voice: false });
    expect(screen.getByTestId("quick-atlas")).toBeInTheDocument();
    expect(screen.queryByTestId("quick-call")).not.toBeInTheDocument();
  });

  it("leaves everything in place when both are set up", async () => {
    renderBar({ chat: true, voice: true });
    expect(screen.getByTestId("quick-call")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("nav-more"));
    expect(screen.getByTestId("more-atlas")).not.toHaveTextContent("Por configurar");
  });

  it("drops the call from the palette too", () => {
    expect(buildPaletteItems(null)).toContain(CALL_ATLAS_ITEM);
    expect(buildPaletteItems(null, { calls: false })).not.toContain(CALL_ATLAS_ITEM);
    expect(buildPaletteItems(null, { calls: false }).map((item) => item.href)).toContain("/atlas");
  });
});
