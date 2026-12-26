import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/actions/projects", () => ({ createProject: vi.fn() }));

const { FirstSteps, resetFirstSteps } = await import("./FirstSteps");
const { EmptyCanvas } = await import("@/components/canvas/EmptyCanvas");

const NOTHING = { project: false, task: false, key: false };

beforeEach(() => {
  window.localStorage.clear();
  resetFirstSteps();
});

describe("FirstSteps", () => {
  it("leads to the first project, task and agent key", () => {
    render(<FirstSteps done={NOTHING} home={false} />);
    const list = screen.getByTestId("first-steps");
    expect(within(list).getAllByRole("listitem")).toHaveLength(3);
    expect(within(list).getByRole("button", { name: "Novo projeto" })).toBeInTheDocument();
    expect(within(list).getByRole("link", { name: "Abrir a Triagem" })).toHaveAttribute(
      "href",
      "/?view=list&inbox=1",
    );
    expect(within(list).getByRole("link", { name: "Criar uma chave" })).toHaveAttribute(
      "href",
      "/settings#api-keys",
    );
  });

  it("ticks a done step and drops its action", () => {
    render(<FirstSteps done={{ ...NOTHING, project: true }} home={false} />);
    const [first] = screen.getAllByRole("listitem");
    expect(first).toHaveTextContent("Cria o teu primeiro projeto, feito");
    expect(screen.queryByRole("button", { name: "Novo projeto" })).not.toBeInTheDocument();
  });

  it("stays hidden in this browser once hidden", async () => {
    const { unmount } = render(<FirstSteps done={NOTHING} home={false} />);
    await userEvent.click(screen.getByRole("button", { name: "Esconder os primeiros passos" }));
    expect(screen.queryByTestId("first-steps")).not.toBeInTheDocument();
    unmount();
    resetFirstSteps();
    render(<FirstSteps done={NOTHING} home={false} />);
    expect(screen.queryByTestId("first-steps")).not.toBeInTheDocument();
  });
});

describe("EmptyCanvas", () => {
  it("shows the steps to a new owner, and a plain way to a project once they are hidden", async () => {
    render(<EmptyCanvas firstSteps={NOTHING} />);
    expect(screen.getByTestId("first-steps")).toBeInTheDocument();
    await act(async () => {
      screen.getByRole("button", { name: "Esconder os primeiros passos" }).click();
    });
    expect(screen.queryByTestId("first-steps")).not.toBeInTheDocument();
    expect(screen.getByTestId("canvas-empty-project")).toBeInTheDocument();
  });

  it("does not teach somebody who has only archived everything", () => {
    render(<EmptyCanvas firstSteps={null} />);
    expect(screen.queryByTestId("first-steps")).not.toBeInTheDocument();
    expect(screen.getByText("Cria o primeiro projeto")).toBeInTheDocument();
  });
});
