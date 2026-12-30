import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { contentsOf, type Directory } from "@/lib/people/directory";

const ok = async () => ({ ok: true as const });
const saveGrant = vi.fn(ok);
const deleteGrant = vi.fn(ok);
const setTeamMember = vi.fn(ok);
const removePerson = vi.fn(async () => ({ ok: true as const, tasks: 2 }));
const invitePerson = vi.fn(async () => ({ ok: true as const, id: "new" }));
const getDirectory = vi.fn();
const refresh = vi.fn();
vi.mock("@/actions/people", () => ({
  saveGrant,
  deleteGrant,
  setTeamMember,
  removePerson,
  invitePerson,
  getDirectory,
  saveTeam: vi.fn(ok),
  deleteTeam: vi.fn(ok),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const { PeoplePanel } = await import("./PeoplePanel");
const { ProjectAccess } = await import("./ProjectAccess");
const { ViewerProvider } = await import("./viewer-context");

const closed = { lead: false, work: "none", docs: "none", clients: "none", money: "none" } as const;
const directory: Directory = {
  people: [
    { id: "ana", name: "Ana", email: "ana@example.com", closedAt: null },
    { id: "rui", name: "Rui", email: "rui@example.com", closedAt: "2026-12-20T10:00:00Z" },
  ],
  departments: [{ id: "mkt", name: "Marketing", memberIds: ["ana"] }],
  grants: [
    { id: "g1", personId: "ana", teamId: null, projectId: "a", ...closed, work: "write" },
    { id: "g2", personId: null, teamId: "mkt", projectId: null, ...closed, docs: "read" },
  ],
  projects: [
    { id: "a", name: "Ferries" },
    { id: "b", name: "Lighthouse" },
  ],
  contents: {
    a: { tasks: 7, notes: 3, reports: 1, conversations: 4 },
    b: { tasks: 5, notes: 0, reports: 2, conversations: 0 },
  },
  successors: [
    { id: "agent-owner", name: "Owner", personId: null },
    { id: "agent-ana", name: "Ana", personId: "ana" },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
});

const openAna = async () => {
  render(<PeoplePanel directory={directory} />);
  await userEvent.click(screen.getByRole("button", { name: /Ana/, expanded: false }));
};

describe("People", () => {
  it("says where each right comes from, and keeps whoever left apart", async () => {
    await openAna();
    const row = screen.getByTestId("person-row");
    expect(within(row).getByTestId("grant-list")).toHaveTextContent("Ferries");
    expect(within(row).getByTestId("grants-through")).toHaveTextContent("Através de Marketing.");
    expect(row).toHaveTextContent("Todos os projetos");
    expect(screen.getByTestId("people-gone")).toHaveTextContent("Rui");
    expect(screen.getAllByTestId("person-row")).toHaveLength(1);
  });

  it("shows what is in the parts before they are opened, and money is never ticked by a role", async () => {
    await openAna();
    await userEvent.click(
      within(screen.getByTestId("person-row")).getByRole("button", { name: "Dar acesso" }),
    );
    const form = screen.getByTestId("grant-form");
    const submit = within(form).getByRole("button", { name: "Dar acesso" });
    expect(submit).toBeDisabled();
    await userEvent.selectOptions(within(form).getByLabelText("Projeto"), "b");
    const preview = () => screen.getByTestId("grant-preview");
    expect(preview()).toHaveTextContent("5 tarefas");
    expect(preview()).not.toHaveTextContent("Clientes:");
    await userEvent.selectOptions(within(form).getByLabelText("Projeto"), "every");
    expect(preview()).toHaveTextContent("12 tarefas");

    await userEvent.click(within(form).getByRole("button", { name: "Responsável" }));
    expect(within(form).getByLabelText("Dinheiro")).toHaveValue("none");
    await userEvent.selectOptions(within(form).getByLabelText("Dinheiro"), "read");
    expect(form).toHaveTextContent("As partes que escolheres.");
    await userEvent.click(submit);
    expect(saveGrant).toHaveBeenCalledWith({
      personId: "ana",
      teamId: null,
      projectId: null,
      lead: true,
      work: "write",
      docs: "write",
      clients: "write",
      money: "read",
    });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("changes a grant without moving it, and takes it away only after a second click", async () => {
    await openAna();
    const list = within(screen.getByTestId("person-row")).getByTestId("grant-list");
    await userEvent.click(within(list).getByRole("button", { name: "Alterar o acesso: Ferries" }));
    expect(within(list).getByLabelText("Projeto")).toBeDisabled();
    await userEvent.selectOptions(within(list).getByLabelText("Documentos"), "read");
    await userEvent.click(within(list).getByRole("button", { name: "Guardar" }));
    expect(saveGrant).toHaveBeenCalledWith(
      expect.objectContaining({ personId: "ana", projectId: "a", work: "write", docs: "read" }),
    );
    await userEvent.click(within(list).getByRole("button", { name: "Retirar o acesso: Ferries" }));
    expect(deleteGrant).not.toHaveBeenCalled();
    await userEvent.click(within(list).getByRole("button", { name: "Retirar" }));
    expect(deleteGrant).toHaveBeenCalledWith("g1");
  });

  it("ends the access of a person, whose tasks never go to themselves", async () => {
    await openAna();
    await userEvent.click(screen.getByRole("button", { name: "Terminar o acesso" }));
    const to = screen.getByLabelText("As tarefas em aberto passam para");
    expect(within(to).queryByRole("option", { name: "Ana" })).toBeNull();
    await userEvent.selectOptions(to, "agent-owner");
    await userEvent.click(screen.getByRole("button", { name: "Terminar o acesso" }));
    expect(removePerson).toHaveBeenCalledWith("ana", "agent-owner");
  });

  it("starts with the form when only the owner is there, and shows why somebody was refused", async () => {
    invitePerson.mockResolvedValueOnce({
      ok: false,
      error: { code: "validation_failed", message: "Before you invite people…" },
    } as never);
    render(<PeoplePanel directory={{ ...directory, people: [], grants: [], departments: [] }} />);
    await userEvent.type(screen.getByLabelText("Nome"), "Ana");
    await userEvent.type(screen.getByLabelText("Email"), "ana@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Dar entrada" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Before you invite people…");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("asks whether an address that comes back is the same person, and sends the answer", async () => {
    const former = { id: "rui", name: "Rui", until: "2026-12-20T10:00:00Z" };
    invitePerson.mockResolvedValueOnce({
      ok: false,
      error: { code: "validation_failed", message: "asked" },
      former,
    } as never);
    render(<PeoplePanel directory={{ ...directory, people: [], grants: [], departments: [] }} />);
    await userEvent.type(screen.getByLabelText("Nome"), "Rita");
    await userEvent.type(screen.getByLabelText("Email"), "rui@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Dar entrada" }));
    const question = await screen.findByRole("group", { name: "A mesma pessoa?" });
    expect(question).toHaveTextContent("como Rui, até 20 dez 2026");
    expect(question).toHaveTextContent("nunca mais pode ser aberta");
    expect(screen.queryByRole("button", { name: "Dar entrada" })).toBeNull();
    await userEvent.click(within(question).getByRole("button", { name: "Não, outra pessoa" }));
    expect(invitePerson).toHaveBeenLastCalledWith({
      name: "Rita",
      email: "rui@example.com",
      former: { id: "rui", same: false },
    });
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it("drops the question when the address changes, and hides an address that was given up", async () => {
    invitePerson.mockResolvedValueOnce({
      ok: false,
      error: { code: "validation_failed", message: "asked" },
      former: { id: "rui", name: "Rui", until: "" },
    } as never);
    const gone = { ...directory.people[1]!, email: "rui@released.invalid" };
    render(
      <PeoplePanel directory={{ ...directory, people: [gone], grants: [], departments: [] }} />,
    );
    expect(screen.getByTestId("people-gone")).toHaveTextContent(
      "o endereço é agora de outra pessoa",
    );
    expect(screen.getByTestId("people-gone")).not.toHaveTextContent("released.invalid");
    await userEvent.type(screen.getByLabelText("Nome"), "Rita");
    await userEvent.type(screen.getByLabelText("Email"), "rui@example.com");
    await userEvent.click(screen.getByRole("button", { name: "Dar entrada" }));
    expect(await screen.findByTestId("same-person")).toHaveTextContent(
      "como Rui. É a mesma pessoa?",
    );
    await userEvent.type(screen.getByLabelText("Email"), "x");
    expect(screen.queryByTestId("same-person")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Dar entrada" }));
    expect(invitePerson).toHaveBeenLastCalledWith({
      name: "Rita",
      email: "rui@example.comx",
      former: undefined,
    });
  });
});

describe("the access of one project", () => {
  it("is not there, nor asked for, until somebody was let in", async () => {
    render(<ProjectAccess projectId="a" />);
    render(
      <ViewerProvider
        value={{ role: "member", id: "ana", name: "Ana", names: { ana: "Ana" }, access: {} }}
      >
        <ProjectAccess projectId="a" />
      </ViewerProvider>,
    );
    expect(screen.queryByTestId("project-access")).toBeNull();
    expect(getDirectory).not.toHaveBeenCalled();
  });

  it("lists who has this project, and who has them all", async () => {
    getDirectory.mockResolvedValue({ ok: true, directory });
    render(
      <ViewerProvider value={{ role: "owner", names: { ana: "Ana" } }}>
        <ProjectAccess projectId="a" />
      </ViewerProvider>,
    );
    expect(await screen.findByTestId("grant-list")).toHaveTextContent("Ana");
    expect(screen.getByTestId("access-everywhere")).toHaveTextContent("Marketing (departamento)");
    await userEvent.click(screen.getByRole("button", { name: "Dar acesso" }));
    await userEvent.selectOptions(screen.getByLabelText("Quem"), "team:mkt");
    const form = screen.getByTestId("grant-form");
    await userEvent.click(within(form).getByRole("button", { name: "Dar acesso" }));
    expect(saveGrant).toHaveBeenCalledWith(
      expect.objectContaining({ personId: null, teamId: "mkt", projectId: "a" }),
    );
  });
});

it("counts what is in one project, or in all", () => {
  expect(contentsOf(directory, "a")).toEqual({ ...directory.contents.a, projects: 1 });
  expect(contentsOf(directory, null)).toMatchObject({ projects: 2, tasks: 12, reports: 3 });
  expect(contentsOf(directory, "unknown")).toMatchObject({ tasks: 0 });
});
