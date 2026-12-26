import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeProject, makeSnapshot, makeTask } from "@/lib/data/fixtures";

const push = vi.fn();
const listPickerProjects = vi.fn(async (): Promise<unknown> => ({ ok: true, projects: [] }));
vi.mock("@/actions/crm-links", () => ({ listPickerProjects }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }),
}));

const { CommandPalette, openCommandPalette } = await import("./CommandPalette");

const PROJECT = "11111111-1111-4111-8111-111111111111";
const snapshot = makeSnapshot({
  projects: [makeProject({ id: PROJECT, slug: "obra", name: "Obra" })],
  tasks: [makeTask({ id: "t1", project_id: PROJECT, title: "Publicar o site" })],
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("CommandPalette", () => {
  it("opens on Cmd/Ctrl+K", async () => {
    const user = userEvent.setup();
    render(<CommandPalette snapshot={snapshot} />);

    expect(screen.queryByTestId("palette-input")).toBeNull();
    await user.keyboard("{Meta>}k{/Meta}");

    expect(await screen.findByTestId("palette-input")).toBeInTheDocument();
  });

  it("closes on a second Cmd/Ctrl+K", async () => {
    const user = userEvent.setup();
    render(<CommandPalette snapshot={snapshot} />);

    await user.keyboard("{Control>}k{/Control}");
    expect(await screen.findByTestId("palette-input")).toBeInTheDocument();

    await user.keyboard("{Control>}k{/Control}");
    await waitFor(() => expect(screen.queryByTestId("palette-input")).toBeNull());
  });

  it("clamps the highlight when the live snapshot shrinks the result list", async () => {
    const user = userEvent.setup();
    const many = makeSnapshot({
      projects: [
        makeProject({ id: "p1", slug: "zz-um", name: "Zz Um" }),
        makeProject({ id: "p2", slug: "zz-dois", name: "Zz Dois" }),
      ],
    });
    const { rerender } = render(<CommandPalette snapshot={many} />);

    await user.keyboard("{Control>}k{/Control}");
    // The portal mounts the dialog one tick after open; wait until it owns the focus.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("palette-input")));
    // Results: the 2 projects + "Pesquisar «zz» em tudo"; the highlight lands on the last row.
    // (A typed query: the 13 fixed destinations plus projects would hit the 16-row cap unevenly.)
    await user.keyboard("zz");
    await user.keyboard("{ArrowDown>2/}");

    // The snapshot loses both projects: 1 row remains, the highlight must clamp to it.
    rerender(<CommandPalette snapshot={makeSnapshot({})} />);
    await user.keyboard("{Enter}");

    expect(push).toHaveBeenCalledWith("/search?q=zz");
  });

  it("finds a project from a page that has no graph", async () => {
    listPickerProjects.mockResolvedValue({ ok: true, projects: [{ id: "p9", name: "Moinho" }] });
    const user = userEvent.setup();
    render(<CommandPalette snapshot={null} />);
    act(() => openCommandPalette());
    await user.type(await screen.findByTestId("palette-input"), "moin");
    await user.click(await screen.findByRole("option", { name: /Moinho/ }));
    expect(push).toHaveBeenCalledWith("/?project=p9");
  });

  // The top bar's Pesquisar button, and the `(admin)` pages that have no graph.
  it("opens from openCommandPalette() and lists the destinations without a snapshot", async () => {
    const user = userEvent.setup();
    render(<CommandPalette snapshot={null} />);

    act(() => openCommandPalette());
    const input = await screen.findByTestId("palette-input");
    expect(input).toHaveAttribute("placeholder", "Pesquisar ou ir para uma página…");

    await user.type(input, "senti");
    await user.click(screen.getByRole("option", { name: /Sentinela/ }));
    expect(push).toHaveBeenCalledWith("/sentinela");
  });

  it("filters and opens a project", async () => {
    const user = userEvent.setup();
    render(<CommandPalette snapshot={snapshot} />);

    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByTestId("palette-input"), "Obra");
    // The full search row also names "Obra"; the project row starts with it.
    await user.click(screen.getByRole("option", { name: /^Obra/ }));

    expect(push).toHaveBeenCalledWith(`/?project=${PROJECT}`);
    expect(screen.queryByTestId("palette-input")).toBeNull();
  });

  // A query that matches no name is still a search: it was "Sem resultados." and
  // Enter did nothing, so the top bar's "Pesquisar" could not find anything on the Sala.
  it("hands a query nothing matches to the full search page, on Enter", async () => {
    const user = userEvent.setup();
    render(<CommandPalette snapshot={null} />);

    act(() => openCommandPalette());
    await user.type(await screen.findByTestId("palette-input"), "servidor da vps");

    expect(screen.queryByTestId("palette-empty")).toBeNull();
    const row = screen.getByTestId("palette-search-all");
    expect(row).toHaveTextContent("Pesquisar «servidor da vps» em tudo");
    expect(screen.getAllByRole("option")).toHaveLength(1);

    await user.keyboard("{Enter}");
    expect(push).toHaveBeenCalledWith("/search?q=servidor%20da%20vps");
    expect(screen.queryByTestId("palette-input")).toBeNull();
  });

  it("keeps the matches first and the full search last on the home page", async () => {
    const user = userEvent.setup();
    render(<CommandPalette snapshot={snapshot} />);

    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByTestId("palette-input"), "publicar");

    const options = screen.getAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "Publicar o siteObra",
      "Pesquisar «publicar» em tudoProjetos, tarefas e notas",
    ]);
    // Enter opens the best match, as before; the full search is one arrow away.
    await user.keyboard("{Enter}");
    expect(push).toHaveBeenCalledWith("/?view=list&q=Publicar%20o%20site");
  });

  // A long project name used to take the row (`shrink-0`) and hide the title.
  it("leads with the task title and caps the project hint beside it", async () => {
    const user = userEvent.setup();
    const long = makeSnapshot({
      projects: [makeProject({ id: PROJECT, slug: "longo", name: "Um projeto ".repeat(8) })],
      tasks: [makeTask({ id: "t1", project_id: PROJECT, title: "Preparar a reunião de obra" })],
    });
    render(<CommandPalette snapshot={long} />);

    await user.keyboard("{Control>}k{/Control}");
    await user.type(await screen.findByTestId("palette-input"), "preparar");

    const row = screen.getByRole("option", { name: /^Preparar a reunião de obra/ });
    const [label, hint] = [...row.children] as HTMLElement[];
    expect(label).toHaveTextContent("Preparar a reunião de obra");
    expect(label).toHaveClass("min-w-0", "truncate", "sm:flex-1");
    expect(hint).toHaveClass("min-w-0", "truncate", "sm:max-w-[40%]");
    expect(hint).not.toHaveClass("shrink-0");
    // Under 40rem the hint goes under the title instead of beside it.
    expect(row).toHaveClass("flex-col", "sm:flex-row");
    expect(row).toHaveAttribute("title", expect.stringContaining("Preparar a reunião de obra"));
  });

  it("reaches Lista, Canvas and Triagem from a page without the graph", async () => {
    const user = userEvent.setup();
    render(<CommandPalette snapshot={null} />);

    act(() => openCommandPalette());
    await user.type(await screen.findByTestId("palette-input"), "inbox");
    await user.click(screen.getByRole("option", { name: /^Triagem/ }));
    expect(push).toHaveBeenCalledWith("/?view=list&inbox=1");
  });
});
