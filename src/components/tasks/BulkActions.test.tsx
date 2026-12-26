import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/shell/Toaster";

const bulkUpdateTasks = vi.fn();
const bulkDeleteTasks = vi.fn();
const bulkRestoreTasks = vi.fn();

vi.mock("@/actions/tasks", () => ({ bulkUpdateTasks, bulkDeleteTasks, bulkRestoreTasks }));

const { BulkActions } = await import("./BulkActions");

const IDS = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
const onDone = vi.fn();

function renderActions(): void {
  render(
    <ToastProvider>
      <BulkActions ids={IDS} onDone={onDone} />
    </ToastProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  bulkUpdateTasks.mockResolvedValue({ ok: true });
  bulkDeleteTasks.mockResolvedValue({ ok: true, ids: IDS });
  bulkRestoreTasks.mockResolvedValue({ ok: true });
});

describe("BulkActions", () => {
  it("renders nothing without a selection", () => {
    render(<BulkActions ids={[]} onDone={onDone} />);
    expect(screen.queryByTestId("bulk-actions")).toBeNull();
  });

  it("applies a status to the whole selection", async () => {
    const user = userEvent.setup();
    renderActions();

    await user.selectOptions(screen.getByLabelText("Alterar estado"), "done");

    await waitFor(() => expect(bulkUpdateTasks).toHaveBeenCalledWith(IDS, { status: "done" }));
    expect(onDone).toHaveBeenCalled();
  });

  it("draws Eliminar in the kit's danger style", () => {
    renderActions();

    expect(screen.getByRole("button", { name: "Eliminar" })).toHaveClass("text-danger");
  });

  it("soft-deletes the selection and offers the undo", async () => {
    const user = userEvent.setup();
    renderActions();

    await user.click(screen.getByRole("button", { name: "Eliminar" }));

    await waitFor(() => expect(bulkDeleteTasks).toHaveBeenCalledWith(IDS));
    expect(onDone).toHaveBeenCalled();
  });

  it("puts the status select back on its placeholder when the apply fails", async () => {
    const user = userEvent.setup();
    bulkUpdateTasks.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "boom" },
    });
    renderActions();

    const select = screen.getByLabelText("Alterar estado") as HTMLSelectElement;
    await user.selectOptions(select, "done");
    await waitFor(() => expect(bulkUpdateTasks).toHaveBeenCalled());

    expect(select.value).toBe("");
    expect(onDone).not.toHaveBeenCalled();
  });

  it("routes the write through applyOverride when the caller owns one", async () => {
    const user = userEvent.setup();
    const applyOverride = vi.fn(async () => ({ ok: true as const }));
    render(
      <ToastProvider>
        <BulkActions ids={IDS} onDone={onDone} applyOverride={applyOverride} />
      </ToastProvider>,
    );

    await user.selectOptions(screen.getByLabelText("Alterar estado"), "done");

    await waitFor(() => expect(applyOverride).toHaveBeenCalledWith(IDS, { status: "done" }));
    expect(bulkUpdateTasks).not.toHaveBeenCalled();
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });

  it("an override failure keeps the caller's selection", async () => {
    const user = userEvent.setup();
    const applyOverride = vi.fn(async () => ({
      ok: false as const,
      error: { message: "boom" },
    }));
    render(
      <ToastProvider>
        <BulkActions ids={IDS} onDone={onDone} applyOverride={applyOverride} />
      </ToastProvider>,
    );

    await user.selectOptions(screen.getByLabelText("Alterar estado"), "done");

    await waitFor(() => expect(applyOverride).toHaveBeenCalled());
    expect(onDone).not.toHaveBeenCalled();
  });

  it("surfaces a failed undo instead of swallowing it", async () => {
    const user = userEvent.setup();
    bulkRestoreTasks.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "restore boom" },
    });
    renderActions();

    await user.click(screen.getByRole("button", { name: "Eliminar" }));
    await waitFor(() => expect(bulkDeleteTasks).toHaveBeenCalled());

    await user.click(await screen.findByRole("button", { name: "Anular" }));

    await waitFor(() => expect(bulkRestoreTasks).toHaveBeenCalledWith(IDS));
  });
});
