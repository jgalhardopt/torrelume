import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const setProjectBoards = vi.fn();
const createBoard = vi.fn();

vi.mock("@/actions/boards", () => ({ setProjectBoards, createBoard }));

const { BoardPicker } = await import("./BoardPicker");
const { boardId, makeBoard, makeBoardProject, projectId } = await import("@/lib/data/fixtures");

const PROJECT = projectId(1);
const OTHER = projectId(2);
const BOARD_A = boardId(1);
const BOARD_B = boardId(2);

const BOARDS = [
  makeBoard({ id: BOARD_A, title: "Studio", slug: "studio" }),
  makeBoard({ id: BOARD_B, title: "2026", slug: "2026", colour: "orange" }),
];

const renderPicker = (links = [makeBoardProject(BOARD_A, PROJECT)]) =>
  render(<BoardPicker projectId={PROJECT} boards={BOARDS} boardProjects={links} />);

beforeEach(() => {
  vi.clearAllMocks();
  setProjectBoards.mockResolvedValue({ ok: true });
  createBoard.mockResolvedValue({ ok: true, id: "created" });
});

describe("BoardPicker", () => {
  it("shows only this project's boards as pressed", () => {
    renderPicker([makeBoardProject(BOARD_A, PROJECT), makeBoardProject(BOARD_B, OTHER)]);

    expect(screen.getByRole("button", { name: "Studio" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "2026" })).toHaveAttribute("aria-pressed", "false");
  });

  it("sends the whole desired set when a board is added", async () => {
    const user = userEvent.setup();
    renderPicker();

    await user.click(screen.getByRole("button", { name: "2026" }));

    expect(setProjectBoards).toHaveBeenCalledTimes(1);
    const [projectArg, idsArg] = setProjectBoards.mock.calls[0] as [string, string[]];
    expect(projectArg).toBe(PROJECT);
    expect([...idsArg].sort()).toEqual([BOARD_A, BOARD_B].sort());
    // Optimistic: the chip is pressed before the server answers.
    expect(screen.getByRole("button", { name: "2026" })).toHaveAttribute("aria-pressed", "true");
  });

  it("removes membership by sending the set without that board", async () => {
    const user = userEvent.setup();
    renderPicker();

    await user.click(screen.getByRole("button", { name: "Studio" }));

    const [, idsArg] = setProjectBoards.mock.calls[0] as [string, string[]];
    expect(idsArg).toEqual([]);
  });

  it("restores the previous set and explains when the write is rejected", async () => {
    setProjectBoards.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "Falhou." },
    });
    const user = userEvent.setup();
    renderPicker();

    await user.click(screen.getByRole("button", { name: "2026" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Falhou.");
    expect(screen.getByRole("button", { name: "2026" })).toHaveAttribute("aria-pressed", "false");
  });

  it("creates a board inline and assigns it to the project in one gesture", async () => {
    const user = userEvent.setup();
    renderPicker([]);

    await user.type(screen.getByLabelText("Novo quadro"), "Studio");
    await user.click(screen.getByRole("button", { name: "Criar" }));

    expect(createBoard).toHaveBeenCalledWith({ title: "Studio", colour: "teal" });
    const [, idsArg] = setProjectBoards.mock.calls[0] as [string, string[]];
    expect(idsArg).toEqual(["created"]);
  });

  it("does not create a board from an empty title", async () => {
    const user = userEvent.setup();
    renderPicker([]);

    await user.click(screen.getByRole("button", { name: "Criar" }));

    expect(createBoard).not.toHaveBeenCalled();
  });

  it("says so when there is no board yet", () => {
    render(<BoardPicker projectId={PROJECT} boards={[]} boardProjects={[]} />);
    expect(screen.getByText(/Ainda não há quadros/)).toBeInTheDocument();
  });
});
