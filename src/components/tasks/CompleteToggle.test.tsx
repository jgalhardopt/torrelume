import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ToastProvider } from "@/components/shell/Toaster";
import { makeTask } from "@/lib/data/fixtures";
import type { ActionResult } from "@/actions/projects";
import { CompleteToggle } from "./CompleteToggle";

const { setTaskStatus } = vi.hoisted(() => ({
  setTaskStatus: vi.fn(async (): Promise<ActionResult> => ({ ok: true })),
}));

vi.mock("@/actions/tasks", () => ({ setTaskStatus }));

function renderToggle(status: "todo" | "in_progress" | "done" = "todo") {
  const task = makeTask({ id: "t1", title: "Rever contrato", status });
  return render(
    <ToastProvider>
      <div onClick={onRowClick}>
        <CompleteToggle task={task} testId="row-complete" />
      </div>
    </ToastProvider>,
  );
}

const onRowClick = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  setTaskStatus.mockResolvedValue({ ok: true });
});

describe("CompleteToggle", () => {
  it("renders unchecked for todo and checked for done", () => {
    const { unmount } = renderToggle();
    const checkbox = screen.getByRole("checkbox", { name: "Concluir Rever contrato" });
    expect(checkbox).not.toBeChecked();
    // Completion is the round control; the square one is always selection.
    expect(checkbox).toHaveClass("torrelume-complete-toggle");
    unmount();

    renderToggle("done");
    expect(screen.getByRole("checkbox", { name: "Reabrir Rever contrato" })).toBeChecked();
  });

  it("ticks done without letting the click open the row", async () => {
    const user = userEvent.setup();
    renderToggle();

    await user.click(screen.getByTestId("row-complete"));

    await waitFor(() => expect(setTaskStatus).toHaveBeenCalledWith("t1", "done"));
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("confirms with an undo toast that reopens the task", async () => {
    const user = userEvent.setup();
    renderToggle();

    await user.click(screen.getByTestId("row-complete"));
    await waitFor(() => expect(setTaskStatus).toHaveBeenCalledWith("t1", "done"));

    expect(screen.getByText("Tarefa concluída.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Anular" }));

    await waitFor(() => expect(setTaskStatus).toHaveBeenCalledWith("t1", "todo"));
  });

  it("undoes to the status the task had, not always to To do", async () => {
    const user = userEvent.setup();
    renderToggle("in_progress");
    await user.click(screen.getByTestId("row-complete"));
    await user.click(await screen.findByRole("button", { name: "Anular" }));
    await waitFor(() => expect(setTaskStatus).toHaveBeenLastCalledWith("t1", "in_progress"));
  });

  it("reopening a done task says so without an undo", async () => {
    const user = userEvent.setup();
    renderToggle("done");

    await user.click(screen.getByTestId("row-complete"));

    await waitFor(() => expect(setTaskStatus).toHaveBeenCalledWith("t1", "todo"));
    expect(screen.getByText("Tarefa reaberta.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Anular" })).not.toBeInTheDocument();
  });

  it("surfaces a failed write as an error toast", async () => {
    setTaskStatus.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "boom" },
    });
    const user = userEvent.setup();
    renderToggle();

    await user.click(screen.getByTestId("row-complete"));

    await waitFor(() => expect(screen.getByText("boom")).toBeInTheDocument());
  });

  it("a rejected action shows the offline error and never leaves the box disabled", async () => {
    setTaskStatus.mockRejectedValueOnce(new Error("Failed to fetch"));
    const user = userEvent.setup();
    renderToggle();

    await user.click(screen.getByTestId("row-complete"));

    await waitFor(() => expect(screen.getByText(/Sem ligação ao servidor/)).toBeInTheDocument());
    expect(screen.getByTestId("row-complete")).not.toBeDisabled();
  });

  it("delegates to onToggle when provided, skipping the action and the toast", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    render(
      <ToastProvider>
        <CompleteToggle
          task={makeTask({ id: "t1", title: "Rever contrato", status: "todo" })}
          testId="row-complete"
          onToggle={onToggle}
        />
      </ToastProvider>,
    );

    await user.click(screen.getByTestId("row-complete"));

    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(setTaskStatus).not.toHaveBeenCalled();
    expect(screen.queryByText("Tarefa concluída.")).not.toBeInTheDocument();
  });
});
