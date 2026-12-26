import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const replace = vi.fn();
const refresh = vi.fn();
let currentParams = new URLSearchParams();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh, push: vi.fn() }),
  useSearchParams: () => currentParams,
}));

const createProject = vi.fn(async () => ({ ok: true as const, id: "new-project-id" }));

vi.mock("@/actions/projects", () => ({ createProject }));

const { NewProjectButton } = await import("./NewProjectButton");
const { setViewportCenter } = await import("./viewport-center");

beforeEach(() => {
  vi.clearAllMocks();
  setViewportCenter(0, 0);
});

describe("NewProjectButton", () => {
  it("submits the published viewport centre as the new project's position", async () => {
    setViewportCenter(240, -60);
    const user = userEvent.setup();

    render(<NewProjectButton />);
    await user.click(screen.getByTestId("new-project-button"));

    const dialog = await screen.findByRole("dialog", { name: "Novo projeto" });
    await user.type(within(dialog).getByLabelText("Nome"), "Novo Projeto");
    await user.click(within(dialog).getByRole("button", { name: "Criar" }));

    await waitFor(() =>
      expect(createProject).toHaveBeenCalledWith({
        name: "Novo Projeto",
        description: "",
        position: { x: 240, y: -60 },
      }),
    );
  });

  it("opens the newly created project via the URL and refreshes the canvas", async () => {
    const user = userEvent.setup();
    render(<NewProjectButton />);

    await user.click(screen.getByTestId("new-project-button"));
    await user.type(await screen.findByLabelText("Nome"), "Atlas");
    await user.click(screen.getByRole("button", { name: "Criar" }));

    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(replace).toHaveBeenCalledWith("/?project=new-project-id", { scroll: false });
    expect(screen.queryByRole("dialog", { name: "Novo projeto" })).not.toBeInTheDocument();
  });

  // From /search?q=foo the list used to open filtered by "foo".
  it("off the home page opens the project on a clean URL, without refreshing the page left", async () => {
    currentParams = new URLSearchParams("q=foo");
    const user = userEvent.setup();
    render(<NewProjectButton home={false} />);

    await user.click(screen.getByTestId("new-project-button"));
    await user.type(await screen.findByLabelText("Nome"), "Atlas");
    await user.click(screen.getByRole("button", { name: "Criar" }));

    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith("/?project=new-project-id", { scroll: false }),
    );
    expect(refresh).not.toHaveBeenCalled();
    currentParams = new URLSearchParams();
  });

  it("on the home page keeps the view and filters it is on", async () => {
    currentParams = new URLSearchParams("view=list&q=obra");
    const user = userEvent.setup();
    render(<NewProjectButton />);

    await user.click(screen.getByTestId("new-project-button"));
    await user.type(await screen.findByLabelText("Nome"), "Atlas");
    await user.click(screen.getByRole("button", { name: "Criar" }));

    await waitFor(() =>
      expect(replace).toHaveBeenCalledWith("/?view=list&q=obra&project=new-project-id", {
        scroll: false,
      }),
    );
    expect(refresh).toHaveBeenCalled();
    currentParams = new URLSearchParams();
  });

  it("includes an explicit slug only when one was typed", async () => {
    const user = userEvent.setup();
    render(<NewProjectButton />);

    await user.click(screen.getByTestId("new-project-button"));
    await user.type(await screen.findByLabelText("Nome"), "Atlas");
    await user.type(screen.getByLabelText("Slug (opcional)"), "atlas-core");
    await user.click(screen.getByRole("button", { name: "Criar" }));

    await waitFor(() =>
      expect(createProject).toHaveBeenCalledWith(expect.objectContaining({ slug: "atlas-core" })),
    );
  });

  it("closes on Escape without submitting", async () => {
    const user = userEvent.setup();
    render(<NewProjectButton />);

    await user.click(screen.getByTestId("new-project-button"));
    await screen.findByRole("dialog", { name: "Novo projeto" });
    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog", { name: "Novo projeto" })).not.toBeInTheDocument();
    expect(createProject).not.toHaveBeenCalled();
  });

  it("shows the action's error message and keeps the dialog open on failure", async () => {
    createProject.mockResolvedValueOnce({
      ok: false,
      error: { code: "validation_failed", message: "Nome inválido." },
    } as never);
    const user = userEvent.setup();
    render(<NewProjectButton />);

    await user.click(screen.getByTestId("new-project-button"));
    await user.type(await screen.findByLabelText("Nome"), "X");
    await user.click(screen.getByRole("button", { name: "Criar" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Nome inválido.");
    expect(screen.getByRole("dialog", { name: "Novo projeto" })).toBeInTheDocument();
  });
});
