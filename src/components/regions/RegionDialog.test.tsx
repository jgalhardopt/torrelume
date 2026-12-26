import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeRegion, regionId } from "@/lib/data/fixtures";

const updateRegion = vi.fn(async () => ({ ok: true as const }));

vi.mock("@/actions/regions", () => ({ updateRegion }));

const { RegionDialog } = await import("./RegionDialog");

const REGION = regionId(1);

const row = makeRegion({ id: REGION, title: "Studio", colour: "teal", opacity: 0.12 });

function renderDialog(
  overrides?: Map<string, Record<string, unknown>>,
  handlers: { onPreview?: () => void; onDelete?: () => void; onClose?: () => void } = {},
) {
  const onPreview = vi.fn(handlers.onPreview);
  const onDelete = vi.fn(handlers.onDelete);
  const onClose = vi.fn(handlers.onClose);

  render(
    <RegionDialog
      regionId={REGION}
      regions={[row]}
      overrides={overrides as never}
      onPreview={onPreview}
      onDelete={onDelete}
      onClose={onClose}
    />,
  );

  return { onPreview, onDelete, onClose };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("RegionDialog", () => {
  it("speaks Portuguese and shows the region's current values", () => {
    renderDialog();

    expect(screen.getByRole("dialog", { name: "Região" })).toBeInTheDocument();
    expect(screen.getByLabelText("Título")).toHaveValue("Studio");
    expect(screen.getByTestId("region-dialog-opacity")).toHaveValue("12");
    expect(screen.getByRole("button", { name: "Turquesa" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("previews a colour and writes it immediately", async () => {
    const user = userEvent.setup();
    const { onPreview } = renderDialog();

    await user.click(screen.getByTestId("region-colour-orange"));

    expect(onPreview).toHaveBeenCalledWith(REGION, { colour: "orange" });
    await waitFor(() => expect(updateRegion).toHaveBeenCalledWith(REGION, { colour: "orange" }));
  });

  it("previews the opacity on every step but writes once, after the drag settles", async () => {
    const { onPreview } = renderDialog();
    const slider = screen.getByTestId("region-dialog-opacity");

    // Three moves of the thumb in quick succession — one drag, as far as the owner is concerned.
    for (const percent of ["20", "35", "50"]) {
      fireEvent.change(slider, { target: { value: percent } });
    }

    // Every step painted…
    expect(onPreview).toHaveBeenCalledTimes(3);
    expect(onPreview).toHaveBeenLastCalledWith(REGION, { opacity: 0.5 });
    // …and nothing written yet.
    expect(updateRegion).not.toHaveBeenCalled();

    // One write, 300 ms after the last movement, carrying the value it settled on.
    await waitFor(() => expect(updateRegion).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(updateRegion).toHaveBeenCalledWith(REGION, { opacity: 0.5 });
  });

  it("bounds the slider by the check constraint (2–60 %)", () => {
    renderDialog();

    const slider = screen.getByTestId("region-dialog-opacity");
    expect(slider).toHaveAttribute("min", "2");
    expect(slider).toHaveAttribute("max", "60");
  });

  it("stacks a region forward and back by one", async () => {
    const user = userEvent.setup();
    const { onPreview } = renderDialog();

    await user.click(screen.getByTestId("region-dialog-forward"));
    expect(onPreview).toHaveBeenCalledWith(REGION, { z_index: 1 });

    await user.click(screen.getByTestId("region-dialog-back"));
    expect(onPreview).toHaveBeenLastCalledWith(REGION, { z_index: -1 });
  });

  it("paints the canvas draft rather than the row while one is in flight", () => {
    renderDialog(new Map([[REGION, { title: "Hotelaria", opacity: 0.4 }]]));

    expect(screen.getByLabelText("Título")).toHaveValue("Hotelaria");
    expect(screen.getByTestId("region-dialog-opacity")).toHaveValue("40");
  });

  it("delegates the delete instead of writing it, so one path owns the undo", async () => {
    const user = userEvent.setup();
    const { onDelete } = renderDialog();

    await user.click(screen.getByTestId("region-dialog-delete"));

    expect(onDelete).toHaveBeenCalledWith(REGION);
    expect(updateRegion).not.toHaveBeenCalled();
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    const { onClose } = renderDialog();

    await user.keyboard("{Escape}");

    expect(onClose).toHaveBeenCalled();
  });

  it("does not rewrite a title the owner did not change", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByLabelText("Título"));
    await user.tab();

    expect(updateRegion).not.toHaveBeenCalled();
  });
});
