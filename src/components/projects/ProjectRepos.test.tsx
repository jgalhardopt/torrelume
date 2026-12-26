import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listProjectRepos = vi.fn();
const addProjectRepo = vi.fn();
const deleteProjectRepo = vi.fn();

vi.mock("@/actions/project-repos", () => ({
  listProjectRepos,
  addProjectRepo,
  deleteProjectRepo,
}));

const { ProjectRepos } = await import("./ProjectRepos");

const PROJECT = "11111111-1111-4111-8111-111111111111";

const repo = (over: Record<string, unknown>) => ({
  id: "repo-1",
  project_id: PROJECT,
  repo_url: "https://github.com/example-owner/studio-app",
  repo_name: "example-owner/studio-app",
  ordinal: 1,
  created_at: "2026-09-19T10:00:00Z",
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  listProjectRepos.mockResolvedValue({ ok: true, repos: [repo({})] });
  addProjectRepo.mockResolvedValue({ ok: true, id: "new" });
  deleteProjectRepo.mockResolvedValue({ ok: true });
});

describe("ProjectRepos", () => {
  it("lists the linked repos and marks the primary", async () => {
    render(<ProjectRepos projectId={PROJECT} />);

    const link = await screen.findByRole("link", { name: "example-owner/studio-app" });
    expect(link).toHaveAttribute("href", "https://github.com/example-owner/studio-app");
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByRole("heading", { name: "Repositórios GitHub (1/2)" })).toBeInTheDocument();
    expect(screen.getByText("principal")).toBeInTheDocument();
  });

  it("shows an empty state", async () => {
    listProjectRepos.mockResolvedValue({ ok: true, repos: [] });
    render(<ProjectRepos projectId={PROJECT} />);

    expect(await screen.findByText("Sem repositórios ligados.")).toBeInTheDocument();
  });

  it("adds a repo and reloads", async () => {
    const user = userEvent.setup();
    render(<ProjectRepos projectId={PROJECT} />);
    await screen.findByRole("link", { name: "example-owner/studio-app" });

    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await user.type(screen.getByLabelText("URL do repositório GitHub"), "https://github.com/a/b");
    await user.click(screen.getByRole("button", { name: "Juntar" }));

    await waitFor(() =>
      expect(addProjectRepo).toHaveBeenCalledWith(PROJECT, { url: "https://github.com/a/b" }),
    );
    expect(listProjectRepos).toHaveBeenCalledTimes(2);
  });

  it("surfaces the server error", async () => {
    addProjectRepo.mockResolvedValue({
      ok: false,
      error: { message: "Máximo de 2 repositórios por projeto." },
    });
    const user = userEvent.setup();
    render(<ProjectRepos projectId={PROJECT} />);
    await screen.findByRole("link", { name: "example-owner/studio-app" });

    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await user.type(screen.getByLabelText("URL do repositório GitHub"), "https://github.com/a/b");
    await user.click(screen.getByRole("button", { name: "Juntar" }));

    expect(await screen.findByTestId("project-repos-error")).toHaveTextContent("Máximo de 2");
  });

  it("disables adding once the cap of two is reached", async () => {
    listProjectRepos.mockResolvedValue({
      ok: true,
      repos: [repo({}), repo({ id: "repo-2", ordinal: 2, repo_name: "a/b" })],
    });
    render(<ProjectRepos projectId={PROJECT} />);
    await screen.findByRole("link", { name: "example-owner/studio-app" });

    expect(screen.getByRole("button", { name: "Adicionar" })).toBeDisabled();
  });

  it("removes a repo", async () => {
    const user = userEvent.setup();
    render(<ProjectRepos projectId={PROJECT} />);
    await screen.findByRole("link", { name: "example-owner/studio-app" });

    await user.click(screen.getByRole("button", { name: "Remover example-owner/studio-app" }));

    await waitFor(() => expect(deleteProjectRepo).toHaveBeenCalledWith("repo-1"));
  });
});
