import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const listProjectLinks = vi.fn();
const addProjectLink = vi.fn();
const updateProjectLink = vi.fn();
const deleteProjectLink = vi.fn();
const reorderProjectLinks = vi.fn();
const refreshGithubMeta = vi.fn();

vi.mock("@/actions/links", () => ({
  listProjectLinks,
  addProjectLink,
  updateProjectLink,
  deleteProjectLink,
  reorderProjectLinks,
  refreshGithubMeta,
}));

const { ProjectLinks } = await import("./ProjectLinks");

const PROJECT = "11111111-1111-4111-8111-111111111111";

const link = (over: Record<string, unknown>) => ({
  id: "link-1",
  project_id: PROJECT,
  kind: "website",
  url: "https://example.com",
  label: null,
  sort_order: 0,
  meta: {},
  created_at: "2026-09-16T10:00:00Z",
  ...over,
});

const REPO = link({
  id: "repo",
  kind: "github",
  url: "https://github.com/example-owner/torrelume",
  label: "torrelume",
  meta: {
    stars: 7,
    pushed_at: "2026-09-15T10:00:00Z",
    fetched_at: "2026-09-16T09:00:00Z",
    full_name: "example-owner/torrelume",
    description: null,
    default_branch: "main",
  },
});

const SITE = link({ id: "site", sort_order: 1, label: "Site" });

beforeEach(() => {
  vi.clearAllMocks();
  listProjectLinks.mockResolvedValue({ ok: true, links: [REPO, SITE] });
  addProjectLink.mockResolvedValue({ ok: true, id: "new" });
  updateProjectLink.mockResolvedValue({ ok: true });
  deleteProjectLink.mockResolvedValue({ ok: true });
  reorderProjectLinks.mockResolvedValue({ ok: true });
  refreshGithubMeta.mockResolvedValue({ ok: true, meta: {}, refreshed: true });
});

describe("ProjectLinks", () => {
  it("lists the links with their host and the cached GitHub line", async () => {
    render(<ProjectLinks projectId={PROJECT} />);

    const repo = await screen.findByRole("link", { name: "torrelume" });
    expect(repo).toHaveAttribute("href", "https://github.com/example-owner/torrelume");
    expect(repo).toHaveAttribute("target", "_blank");
    expect(repo.getAttribute("rel")).toContain("noopener");

    expect(screen.getByText("github.com")).toBeInTheDocument();
    expect(screen.getByTestId("project-link-meta")).toHaveTextContent("★ 7");
    expect(screen.getByTestId("project-link-meta")).toHaveTextContent("atualizado");
    expect(screen.getByRole("heading", { name: "Ligações (2)" })).toBeInTheDocument();
  });

  it("shows an empty state", async () => {
    listProjectLinks.mockResolvedValue({ ok: true, links: [] });
    render(<ProjectLinks projectId={PROJECT} />);

    // The empty state says how to add the first one.
    expect(await screen.findByText(/Sem ligações\. Junta/)).toBeInTheDocument();
  });

  it("adds a link and reloads", async () => {
    const user = userEvent.setup();
    render(<ProjectLinks projectId={PROJECT} />);
    await screen.findByRole("link", { name: "torrelume" });

    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await user.type(screen.getByLabelText("URL da ligação"), "https://github.com/a/b");
    await user.click(screen.getByRole("button", { name: "Juntar" }));

    await waitFor(() =>
      expect(addProjectLink).toHaveBeenCalledWith(PROJECT, { url: "https://github.com/a/b" }),
    );
    expect(listProjectLinks).toHaveBeenCalledTimes(2);
  });

  it("refuses a non-https URL in the form, without calling the server", async () => {
    const user = userEvent.setup();
    render(<ProjectLinks projectId={PROJECT} />);
    await screen.findByRole("link", { name: "torrelume" });

    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    await user.type(screen.getByLabelText("URL da ligação"), "http://example.com");
    await user.click(screen.getByRole("button", { name: "Juntar" }));

    expect(await screen.findByTestId("project-links-error")).toHaveTextContent(
      "Só ligações https://.",
    );
    expect(addProjectLink).not.toHaveBeenCalled();
  });

  it("deletes a link", async () => {
    const user = userEvent.setup();
    render(<ProjectLinks projectId={PROJECT} />);
    await screen.findByRole("link", { name: "torrelume" });

    await user.click(screen.getByRole("button", { name: "Remover Site" }));

    await waitFor(() => expect(deleteProjectLink).toHaveBeenCalledWith("site"));
  });

  it("edits a label", async () => {
    const user = userEvent.setup();
    render(<ProjectLinks projectId={PROJECT} />);
    await screen.findByRole("link", { name: "torrelume" });

    await user.click(screen.getByRole("button", { name: "Editar Site" }));
    const field = screen.getByLabelText("Etiqueta");
    await user.clear(field);
    await user.type(field, "Website");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() =>
      expect(updateProjectLink).toHaveBeenCalledWith("site", { label: "Website" }),
    );
  });

  it("reorders with the up/down buttons and refreshes GitHub metadata", async () => {
    const user = userEvent.setup();
    render(<ProjectLinks projectId={PROJECT} />);
    await screen.findByRole("link", { name: "torrelume" });

    // The first row cannot move up, the last cannot move down.
    expect(screen.getByRole("button", { name: "Subir torrelume" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Descer Site" })).toBeDisabled();

    await user.click(screen.getByRole("button", { name: "Subir Site" }));
    await waitFor(() =>
      expect(reorderProjectLinks).toHaveBeenCalledWith(PROJECT, ["site", "repo"]),
    );

    await user.click(screen.getByRole("button", { name: "Atualizar dados de torrelume" }));
    await waitFor(() => expect(refreshGithubMeta).toHaveBeenCalledWith("repo"));
  });

  it("surfaces a failed load inline", async () => {
    listProjectLinks.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "boom" },
    });
    render(<ProjectLinks projectId={PROJECT} />);

    expect(await screen.findByTestId("project-links-error")).toHaveTextContent("boom");
  });
});
