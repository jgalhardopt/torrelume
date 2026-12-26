import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const updateBoard = vi.fn();
const deleteBoard = vi.fn();
const setBoardProjects = vi.fn();
const removeBoardImage = vi.fn();
const createBoardImageUploadUrls = vi.fn();
const commitBoardImage = vi.fn();
const refresh = vi.fn();

vi.mock("@/actions/boards", () => ({
  updateBoard,
  deleteBoard,
  setBoardProjects,
  removeBoardImage,
  createBoardImageUploadUrls,
  commitBoardImage,
}));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const { BoardDialog } = await import("./BoardDialog");
const { boardId, makeBoard, makeBoardProject, makeProject, projectId } =
  await import("@/lib/data/fixtures");

const BOARD = boardId(1);
const A = projectId(1);
const B = projectId(2);

const PROJECTS = [
  makeProject({ id: A, name: "Vila Norte" }),
  makeProject({ id: B, name: "Casa do Mar" }),
];

const BOARDS = [makeBoard({ id: BOARD, title: "Studio", slug: "studio" })];

const onClose = vi.fn();

const renderDialog = (
  props: Partial<React.ComponentProps<typeof BoardDialog>> = {},
): ReturnType<typeof render> =>
  render(
    <BoardDialog
      boardId={BOARD}
      boards={BOARDS}
      projects={PROJECTS}
      boardProjects={[makeBoardProject(BOARD, A)]}
      onClose={onClose}
      {...props}
    />,
  );

beforeEach(() => {
  vi.clearAllMocks();
  updateBoard.mockResolvedValue({ ok: true });
  deleteBoard.mockResolvedValue({ ok: true });
  setBoardProjects.mockResolvedValue({ ok: true });
  removeBoardImage.mockResolvedValue({ ok: true });
});

describe("BoardDialog", () => {
  it("opens as a modal dialog on the board", () => {
    renderDialog();
    expect(screen.getByRole("dialog", { name: "Quadro Studio" })).toBeInTheDocument();
  });

  it("checks exactly the projects this board groups", () => {
    renderDialog();

    expect(screen.getByRole("checkbox", { name: "Vila Norte" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Casa do Mar" })).not.toBeChecked();
  });

  it("sends the whole desired member set when a project is added", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole("checkbox", { name: "Casa do Mar" }));

    const [boardArg, idsArg] = setBoardProjects.mock.calls[0] as [string, string[]];
    expect(boardArg).toBe(BOARD);
    expect([...idsArg].sort()).toEqual([A, B].sort());
    expect(screen.getByRole("checkbox", { name: "Casa do Mar" })).toBeChecked();
  });

  it("renames on Enter and never rewrites the slug", async () => {
    const user = userEvent.setup();
    renderDialog();

    const input = screen.getByLabelText("Título");
    await user.clear(input);
    await user.type(input, "Studio PT{Enter}");

    expect(updateBoard).toHaveBeenCalledWith(BOARD, { title: "Studio PT" });
  });

  it("recolours from the closed brand palette", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.selectOptions(screen.getByLabelText("Cor"), "orange");

    expect(updateBoard).toHaveBeenCalledWith(BOARD, { colour: "orange" });
  });

  it("arms the delete before it fires, then closes", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByTestId("board-dialog-delete"));
    expect(deleteBoard).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("board-dialog-confirm-delete"));
    expect(deleteBoard).toHaveBeenCalledWith(BOARD);
    expect(onClose).toHaveBeenCalled();
  });

  it("paints the signed image and offers to remove it", async () => {
    const user = userEvent.setup();
    renderDialog({ imageUrl: "https://storage.test/board?token=t" });

    expect(screen.getByTestId("board-dialog-preview")).toHaveAttribute(
      "src",
      "https://storage.test/board?token=t",
    );

    await user.click(screen.getByTestId("board-dialog-remove-image"));

    expect(removeBoardImage).toHaveBeenCalledWith(BOARD);
    expect(screen.queryByTestId("board-dialog-preview")).not.toBeInTheDocument();
  });

  it("offers to choose an image when the board has none", () => {
    renderDialog();
    expect(screen.getByTestId("board-dialog-choose")).toHaveTextContent("Escolher");
    expect(screen.queryByTestId("board-dialog-remove-image")).not.toBeInTheDocument();
  });

  it("surfaces a rejected membership write and restores the previous set", async () => {
    setBoardProjects.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "Falhou." },
    });
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole("checkbox", { name: "Casa do Mar" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Falhou.");
    expect(screen.getByRole("checkbox", { name: "Casa do Mar" })).not.toBeChecked();
  });

  it("closes on Esc", async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.keyboard("{Escape}");

    expect(onClose).toHaveBeenCalled();
  });

  it("degrades to a message when the board has gone away under it", () => {
    renderDialog({ boards: [] });
    expect(screen.getByText("Quadro não encontrado.")).toBeInTheDocument();
  });
});
