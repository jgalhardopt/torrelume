import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ToastProvider, useToast } from "./Toaster";

/** A tiny consumer so the provider can be exercised without the whole workspace. */
function Trigger() {
  const toast = useToast();
  return (
    <>
      <button type="button" onClick={() => toast.success("feito")}>
        ok
      </button>
      <button type="button" onClick={() => toast.error("falhou")}>
        bad
      </button>
    </>
  );
}

describe("ToastProvider", () => {
  it("announces a success as status and an error as alert", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "ok" }));
    expect(screen.getByRole("status")).toHaveTextContent("feito");

    await user.click(screen.getByRole("button", { name: "bad" }));
    expect(screen.getByRole("alert")).toHaveTextContent("falhou");
  });

  it("dismisses a toast with its close button", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "ok" }));
    await user.click(screen.getByRole("button", { name: "Fechar aviso" }));

    expect(screen.queryByRole("status")).toBeNull();
  });

  it("is a no-op outside a provider, so isolated components need no wrapper", async () => {
    const user = userEvent.setup();
    render(<Trigger />);

    await user.click(screen.getByRole("button", { name: "ok" }));

    expect(screen.queryByTestId("toast")).toBeNull();
  });

  it("runs a toast action (the delete undo) and dismisses the toast", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();

    function WithAction() {
      const toast = useToast();
      return (
        <button
          type="button"
          onClick={() => toast.success("Tarefa eliminada.", { label: "Anular", onClick })}
        >
          del
        </button>
      );
    }

    render(
      <ToastProvider>
        <WithAction />
      </ToastProvider>,
    );

    await user.click(screen.getByRole("button", { name: "del" }));
    await user.click(screen.getByRole("button", { name: "Anular" }));

    expect(onClick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("an action toast is never auto-dismissed, so the undo cannot expire", () => {
    vi.useFakeTimers();
    try {
      function WithAction() {
        const toast = useToast();
        return (
          <button
            type="button"
            onClick={() =>
              toast.success("Tarefa eliminada.", { label: "Anular", onClick: () => {} })
            }
          >
            del
          </button>
        );
      }

      render(
        <ToastProvider>
          <WithAction />
        </ToastProvider>,
      );

      fireEvent.click(screen.getByRole("button", { name: "del" }));
      vi.advanceTimersByTime(60_000);

      expect(screen.getByRole("status")).toHaveTextContent("Tarefa eliminada.");
    } finally {
      vi.useRealTimers();
    }
  });
});
