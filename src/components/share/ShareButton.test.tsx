import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const createShareLink = vi.fn();
const revokeShareLink = vi.fn();
const listShareLinks = vi.fn();

vi.mock("@/actions/share", () => ({ createShareLink, revokeShareLink, listShareLinks }));

const { ShareButton } = await import("./ShareButton");

const PROJECT_ID = "33333333-3333-4333-8333-333333333333";
const TASK_ID = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  vi.clearAllMocks();
  listShareLinks.mockResolvedValue({ ok: true, links: [] });
});

describe("ShareButton", () => {
  it("opens the dialog on the project scope and closes it again", async () => {
    const user = userEvent.setup();
    render(<ShareButton scope="project" projectId={PROJECT_ID} name="Atlas" />);

    const button = screen.getByRole("button", { name: "Partilhar" });
    expect(button).toHaveAttribute("aria-haspopup", "dialog");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(button);

    const dialog = await screen.findByRole("dialog", { name: "Partilhar" });
    expect(dialog).toHaveTextContent("Projeto: Atlas");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("opens the dialog on the task_list scope with the selected ids", async () => {
    const user = userEvent.setup();
    render(<ShareButton scope="task_list" taskIds={[TASK_ID]} />);

    await user.click(screen.getByRole("button", { name: "Partilhar seleção" }));

    expect(await screen.findByTestId("share-scope-summary")).toHaveTextContent(
      "1 tarefa selecionada",
    );
  });

  it("renders nothing when the selection is empty", () => {
    render(<ShareButton scope="task_list" taskIds={[]} />);

    expect(screen.queryByTestId("share-button")).not.toBeInTheDocument();
  });
});
