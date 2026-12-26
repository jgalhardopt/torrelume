import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ContactConversation,
  ContactDetail,
  DirectoryContact,
  DirectoryOrganization,
  OrganizationDetail,
} from "@/actions/contacts";

/** `/contactos`: the list's states and search, a person's page, an organisation's. */
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const contactsActions = vi.hoisted(() => ({
  createContact: vi.fn(),
  createOrganization: vi.fn(),
  deleteContact: vi.fn(),
  setContactArchived: vi.fn(),
  addOrganizationDomain: vi.fn(),
  removeOrganizationDomain: vi.fn(),
  deleteOrganization: vi.fn(),
  setOrganizationArchived: vi.fn(),
  updateOrganization: vi.fn(),
}));
vi.mock("@/actions/contacts", () => contactsActions);

const crmActions = vi.hoisted(() => ({
  updateContact: vi.fn(),
  updateInteraction: vi.fn(),
  deleteInteraction: vi.fn(),
  logInteraction: vi.fn(),
}));
vi.mock("@/actions/crm", () => crmActions);

const { ContactsDirectory } = await import("./ContactsDirectory");
const { ContactDetailView, startingProject } = await import("./ContactDetailView");
const { OrganizationDetailView } = await import("./OrganizationDetailView");

const NOW = new Date("2026-12-10T15:00:00Z");
const TOMAS = "22222222-2222-4222-8222-222222222222";
const CLARA = "33333333-3333-4333-8333-333333333333";
const FENNIMOOR = "44444444-4444-4444-8444-444444444444";
const OBRA = "55555555-5555-4555-8555-555555555555";

const person = (over: Partial<DirectoryContact> = {}): DirectoryContact => ({
  id: TOMAS,
  name: "Tomas Vidal",
  job_title: "Gerente",
  organization: { id: FENNIMOOR, name: "Fennimoor" },
  phones: ["+351 912 345 678"],
  emails: [{ email: "tomas@fennimoor.example", is_primary: true }],
  tags: [],
  archived: false,
  last_contact_at: "2026-12-09T10:00:00Z",
  created_by: "owner",
  ...over,
});

const ANA_ROW = person({
  id: CLARA,
  name: "Clara Nunes",
  job_title: null,
  organization: null,
  phones: [],
  emails: [],
  archived: true,
  last_contact_at: null,
});

const ORG: DirectoryOrganization = {
  id: FENNIMOOR,
  name: "Fennimoor",
  kind: "client",
  tax_id: null,
  domains: ["fennimoor.example"],
  tags: [],
  archived: false,
  people: 1,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(window, "confirm").mockReturnValue(true);
  for (const fn of Object.values(contactsActions)) fn.mockResolvedValue({ ok: true });
  for (const fn of Object.values(crmActions)) fn.mockResolvedValue({ ok: true });
});

describe("ContactsDirectory", () => {
  it("lists the active people with one-tap call and write, and the last contact", () => {
    render(
      <ContactsDirectory
        tab="pessoas"
        contacts={[person(), ANA_ROW]}
        organizations={[ORG]}
        now={NOW}
      />,
    );
    const rows = screen.getAllByTestId("contact-row");
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(within(row).getByRole("link", { name: "Tomas Vidal" })).toHaveAttribute(
      "href",
      `/contactos/${TOMAS}`,
    );
    expect(within(row).getByRole("link", { name: "Ligar a Tomas Vidal" })).toHaveAttribute(
      "href",
      "tel:+351912345678",
    );
    expect(within(row).getByRole("link", { name: "Escrever a Tomas Vidal" })).toHaveAttribute(
      "href",
      "mailto:tomas@fennimoor.example",
    );
    expect(row).toHaveTextContent("Gerente · Fennimoor");
    expect(row).toHaveTextContent("Última conversa 9 dez");
  });

  it("searches by phone digits and shows the archived with a chip", async () => {
    const user = userEvent.setup();
    render(<ContactsDirectory tab="pessoas" contacts={[person(), ANA_ROW]} organizations={[]} />);
    await user.type(screen.getByRole("searchbox", { name: "Procurar pessoas" }), "912345");
    expect(screen.getAllByTestId("contact-row")).toHaveLength(1);

    await user.clear(screen.getByRole("searchbox"));
    await user.click(screen.getByRole("button", { name: "Arquivados" }));
    const rows = screen.getAllByTestId("contact-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("Clara Nunes");
    expect(rows[0]).toHaveTextContent("arquivado");
    expect(rows[0]).toHaveTextContent("Sem conversas");
  });

  it("marks the people Atlas added 'por Atlas' and nobody else", () => {
    render(
      <ContactsDirectory
        tab="pessoas"
        contacts={[person(), person({ id: CLARA, name: "Clara Nunes", created_by: "atlas" })]}
        organizations={[]}
      />,
    );
    const [tomas, clara] = screen.getAllByTestId("contact-row");
    expect(clara).toHaveTextContent("Clara Nunes");
    expect(within(clara!).getByText("por Atlas")).toHaveClass("text-orange");
    expect(tomas).not.toHaveTextContent("por Atlas");
  });

  it("a search with no match says so and offers to see everyone", async () => {
    const user = userEvent.setup();
    render(<ContactsDirectory tab="pessoas" contacts={[person(), ANA_ROW]} organizations={[]} />);
    await user.type(screen.getByRole("searchbox"), "clara");
    expect(screen.getByText("Nada corresponde a «clara».")).toBeInTheDocument();
    expect(screen.getByText("A pesquisa só lê os ativos.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Ver todos" }));
    expect(screen.getAllByTestId("contact-row")).toHaveLength(2);
  });

  it("an empty list explains and offers the first person", async () => {
    const user = userEvent.setup();
    render(<ContactsDirectory tab="pessoas" contacts={[]} organizations={[]} />);
    expect(screen.getByText("Ainda não há pessoas.")).toBeInTheDocument();
    expect(screen.queryByRole("searchbox")).toBeNull();
    const empty = screen.getByText("Ainda não há pessoas.").parentElement!;
    await user.click(within(empty).getByRole("button", { name: "Nova pessoa" }));
    expect(screen.getByRole("form", { name: "Nova pessoa" })).toBeInTheDocument();
  });

  it("Importar opens the import panel on the people tab only", async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <ContactsDirectory tab="pessoas" contacts={[person()]} organizations={[]} />,
    );
    await user.click(screen.getByRole("button", { name: "Importar" }));
    expect(screen.getByTestId("contact-import")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Nova pessoa" })).toBeNull();
    unmount();
    render(<ContactsDirectory tab="organizacoes" contacts={[]} organizations={[]} />);
    expect(screen.queryByRole("button", { name: "Importar" })).toBeNull();
  });

  it("creates a person with an organisation and opens their page", async () => {
    const user = userEvent.setup();
    contactsActions.createContact.mockResolvedValue({ ok: true, id: CLARA });
    render(<ContactsDirectory tab="pessoas" contacts={[person()]} organizations={[ORG]} />);
    await user.click(screen.getByRole("button", { name: "Nova pessoa" }));
    const form = screen.getByRole("form", { name: "Nova pessoa" });
    await user.type(within(form).getByLabelText("Nome"), "Clara");
    await user.selectOptions(within(form).getByLabelText("Organização"), FENNIMOOR);
    await user.type(
      within(form).getByLabelText(/Emails/),
      "clara@fennimoor.example{enter}geral@fennimoor.example",
    );
    await user.click(within(form).getByRole("button", { name: "Criar" }));
    expect(contactsActions.createContact).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Clara",
        organization_id: FENNIMOOR,
        emails: ["clara@fennimoor.example", "geral@fennimoor.example"],
      }),
    );
    expect(router.push).toHaveBeenCalledWith(`/contactos/${CLARA}`);
  });

  it("shows a refusal from the server in the form, and stays", async () => {
    const user = userEvent.setup();
    contactsActions.createContact.mockResolvedValue({
      ok: false,
      error: {
        code: "validation_failed",
        message: "O email tomas@fennimoor.example já pertence a Tomas.",
      },
    });
    render(<ContactsDirectory tab="pessoas" contacts={[person()]} organizations={[]} />);
    await user.click(screen.getByRole("button", { name: "Nova pessoa" }));
    await user.type(screen.getByLabelText("Nome"), "Outro");
    await user.click(screen.getByRole("button", { name: "Criar" }));
    expect(screen.getByRole("alert")).toHaveTextContent("já pertence a Tomas");
    expect(router.push).not.toHaveBeenCalled();
  });

  it("the organisations tab lists kind, domains and headcount", () => {
    render(<ContactsDirectory tab="organizacoes" contacts={[person()]} organizations={[ORG]} />);
    const row = screen.getByTestId("organization-row");
    expect(row).toHaveTextContent("Cliente · fennimoor.example · 1 pessoa");
    expect(within(row).getByRole("link", { name: "Fennimoor" })).toHaveAttribute(
      "href",
      `/contactos/organizacoes/${FENNIMOOR}`,
    );
    expect(screen.getByRole("link", { name: /Pessoas/ })).toHaveAttribute("href", "/contactos");
  });
});

const talk = (over: Partial<ContactConversation> = {}): ContactConversation => ({
  id: "t1",
  kind: "call",
  direction: "out",
  occurred_at: "2026-12-09T10:00:00Z",
  duration_min: 12,
  outcome: "connected",
  subject: null,
  summary_md: "Aceita a proposta.",
  ai_summary_md: null,
  next_step: "Enviar proposta",
  next_step_due: "2026-12-05",
  follow_up_task_id: null,
  mail_from: null,
  source: "text",
  created_by: "owner",
  people: [
    { id: CLARA, name: "Clara Nunes" },
    { id: TOMAS, name: "Tomas Vidal" },
  ],
  project: { id: OBRA, name: "Obra" },
  follow_up_open: null,
  ...over,
});

const detail = (over: Partial<ContactDetail> = {}): ContactDetail => ({
  id: TOMAS,
  name: "Tomas Vidal",
  job_title: "Gerente",
  organization: { id: FENNIMOOR, name: "Fennimoor" },
  phones: ["+351 912 345 678"],
  emails: [{ email: "tomas@fennimoor.example", is_primary: true }],
  notes_md: "Prefere manhãs.",
  tags: ["vip"],
  archived_at: null,
  created_at: "2026-11-01T00:00:00Z",
  created_by: "owner",
  projects: [{ id: OBRA, name: "Obra", status: "active", role: "decisor", is_primary: true }],
  conversations: [talk()],
  ...over,
});

describe("ContactDetailView", () => {
  it("shows call / write, last contact, an overdue next step, the timeline and the projects", () => {
    render(<ContactDetailView contact={detail()} organizations={[]} now={NOW} />);
    expect(screen.getByRole("heading", { level: 1, name: "Tomas Vidal" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "+351 912 345 678" })).toHaveAttribute(
      "href",
      "tel:+351912345678",
    );
    expect(screen.getByRole("link", { name: "tomas@fennimoor.example" })).toHaveAttribute(
      "href",
      "mailto:tomas@fennimoor.example",
    );
    expect(screen.getByTestId("last-contact")).toHaveTextContent("Última conversa: 9 dez, 10:00");

    const steps = screen.getByTestId("next-steps");
    expect(steps).toHaveTextContent("Enviar proposta");
    expect(within(steps).getByText(/Atrasado/)).toHaveClass("text-terracotta");

    const row = screen.getByTestId("conversation-row");
    // The others who took part, not the person whose page this is; and the project.
    expect(row).toHaveTextContent("Clara Nunes");
    expect(row.querySelector("p")?.textContent).not.toContain("Tomas Vidal");
    expect(within(row).getByRole("link", { name: "Obra" })).toHaveAttribute(
      "href",
      `/?project=${OBRA}`,
    );

    const projects = screen.getByTestId("contact-projects");
    expect(projects).toHaveTextContent("decisor");
    expect(projects).toHaveTextContent("principal");
  });

  it("says 'por Atlas' beside the date for a person Atlas added", () => {
    const { unmount } = render(
      <ContactDetailView contact={detail({ created_by: "atlas" })} organizations={[]} />,
    );
    expect(screen.getByText("No Torrelume desde").nextElementSibling).toHaveTextContent(
      /por Atlas/,
    );
    unmount();
    render(<ContactDetailView contact={detail()} organizations={[]} />);
    expect(screen.getByText("No Torrelume desde").nextElementSibling).not.toHaveTextContent(
      /Atlas/,
    );
  });

  it("with no conversations: says so, and no next steps section", () => {
    render(<ContactDetailView contact={detail({ conversations: [] })} organizations={[]} />);
    expect(screen.getByTestId("last-contact")).toHaveTextContent("Ainda sem conversas registadas.");
    expect(screen.getByText("Ainda sem conversas.")).toBeInTheDocument();
    expect(screen.queryByTestId("next-steps")).toBeNull();
  });

  it("Registar chamada logs against them, in the project chosen", async () => {
    const user = userEvent.setup();
    crmActions.logInteraction.mockResolvedValue({ ok: true, id: "i", taskId: null });
    render(<ContactDetailView contact={detail()} organizations={[]} now={NOW} />);
    await user.click(screen.getByRole("button", { name: "Registar chamada" }));
    const form = screen.getByTestId("log-interaction-form");
    // One project of theirs: it comes chosen; "Sem projeto" is the other chip.
    expect(within(form).getByRole("button", { name: "Obra" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(within(form).getByRole("button", { name: "Guardar" }));
    expect(crmActions.logInteraction).toHaveBeenCalledWith(
      expect.objectContaining({ project_id: OBRA, contact_ids: [TOMAS] }),
    );
    expect(router.refresh).toHaveBeenCalled();
  });

  it("Colar transcrição opens the transcript form in place of the call form", async () => {
    const user = userEvent.setup();
    render(<ContactDetailView contact={detail()} organizations={[]} now={NOW} />);
    await user.click(screen.getByRole("button", { name: "Colar transcrição" }));
    expect(screen.getByTestId("transcript-form")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Registar chamada" })).toBeNull();
    await user.click(screen.getAllByRole("button", { name: "Cancelar" })[0]!);
    expect(screen.queryByTestId("transcript-form")).toBeNull();
    expect(screen.getByRole("button", { name: "Registar chamada" })).toBeInTheDocument();
  });

  it("starts on the project of their latest conversation, then the principal one, else none", async () => {
    const SITE = "77777777-7777-4777-8777-777777777777";
    const projects = [
      { id: OBRA, name: "Obra", status: "active", role: "cliente", is_primary: true },
      { id: SITE, name: "Site", status: "active", role: "decisor", is_primary: false },
    ];
    expect(
      startingProject({
        projects,
        conversations: [
          talk({ id: "a", project: null }),
          talk({ id: "b", project: { id: SITE, name: "Site" } }),
        ],
      }),
    ).toBe(SITE);
    expect(startingProject({ projects, conversations: [talk({ project: null })] })).toBe(OBRA);
    expect(
      startingProject({
        projects: projects.map((p) => ({ ...p, is_primary: false })),
        conversations: [],
      }),
    ).toBeNull();
    expect(startingProject({ projects: [], conversations: [talk()] })).toBeNull();

    const user = userEvent.setup();
    render(
      <ContactDetailView
        contact={detail({
          projects,
          conversations: [talk({ project: { id: SITE, name: "Site" } })],
        })}
        organizations={[]}
        now={NOW}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Registar chamada" }));
    const form = screen.getByTestId("log-interaction-form");
    expect(within(form).getByRole("button", { name: "Site" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.click(within(form).getByRole("button", { name: "Sem projeto" }));
    expect(within(form).getByRole("button", { name: "Sem projeto" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("without a project the follow-up task is not offered", async () => {
    const user = userEvent.setup();
    render(<ContactDetailView contact={detail()} organizations={[]} now={NOW} />);
    await user.click(screen.getByRole("button", { name: "Registar chamada" }));
    expect(screen.getByLabelText("Criar tarefa de seguimento no projeto")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sem projeto" }));
    expect(screen.queryByLabelText("Criar tarefa de seguimento no projeto")).toBeNull();
  });

  it("edits the details through updateContact, organisation included", async () => {
    const user = userEvent.setup();
    render(
      <ContactDetailView
        contact={detail()}
        organizations={[
          { id: FENNIMOOR, name: "Fennimoor" },
          { id: CLARA, name: "Outra" },
        ]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Editar" }));
    const form = screen.getByRole("form", { name: "Editar Tomas Vidal" });
    await user.selectOptions(within(form).getByLabelText("Organização"), "");
    await user.click(within(form).getByRole("button", { name: "Guardar" }));
    expect(crmActions.updateContact).toHaveBeenCalledWith(
      TOMAS,
      expect.objectContaining({
        organization_id: null,
        tags: ["vip"],
        notes_md: "Prefere manhãs.",
      }),
    );
  });

  it("archives, and deletes after a confirm that says the conversations stay", async () => {
    const user = userEvent.setup();
    render(<ContactDetailView contact={detail()} organizations={[]} />);
    await user.click(screen.getByRole("button", { name: "Arquivar" }));
    expect(contactsActions.setContactArchived).toHaveBeenCalledWith(TOMAS, true);

    await user.click(screen.getByRole("button", { name: "Apagar pessoa" }));
    expect(window.confirm).toHaveBeenLastCalledWith(expect.stringContaining("As conversas ficam"));
    expect(contactsActions.deleteContact).toHaveBeenCalledWith(TOMAS);
    expect(router.push).toHaveBeenCalledWith("/contactos");
  });

  it("an archived person offers Reativar", async () => {
    const user = userEvent.setup();
    render(
      <ContactDetailView
        contact={detail({ archived_at: "2026-12-01T00:00:00Z" })}
        organizations={[]}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Reativar" }));
    expect(contactsActions.setContactArchived).toHaveBeenCalledWith(TOMAS, false);
  });
});

const ORG_DETAIL: OrganizationDetail = {
  id: FENNIMOOR,
  name: "Fennimoor",
  kind: "client",
  tax_id: "PT509999990",
  website: "https://fennimoor.example",
  phone: null,
  notes_md: null,
  tags: [],
  archived_at: null,
  domains: ["fennimoor.example"],
  people: [
    {
      id: TOMAS,
      name: "Tomas Vidal",
      job_title: null,
      phones: [],
      email: "tomas@fennimoor.example",
      archived: false,
    },
  ],
};

describe("OrganizationDetailView", () => {
  it("lists its people and domains", () => {
    render(<OrganizationDetailView organization={ORG_DETAIL} />);
    expect(screen.getByTestId("organization-people")).toHaveTextContent("Tomas Vidal");
    expect(screen.getByTestId("organization-domains")).toHaveTextContent("fennimoor.example");
  });

  it("shows the server's refusal of a webmail domain beside the field", async () => {
    const user = userEvent.setup();
    contactsActions.addOrganizationDomain.mockResolvedValue({
      ok: false,
      error: {
        code: "validation_failed",
        message: "gmail.com é um domínio de webmail: não identifica uma organização.",
      },
    });
    render(<OrganizationDetailView organization={ORG_DETAIL} />);
    await user.type(screen.getByLabelText("Domínio"), "gmail.com");
    await user.click(screen.getByRole("button", { name: "Juntar" }));
    expect(contactsActions.addOrganizationDomain).toHaveBeenCalledWith(FENNIMOOR, "gmail.com");
    expect(screen.getByRole("alert")).toHaveTextContent("domínio de webmail");
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("removes a domain", async () => {
    const user = userEvent.setup();
    render(<OrganizationDetailView organization={ORG_DETAIL} />);
    await user.click(screen.getByRole("button", { name: "Tirar fennimoor.example" }));
    expect(contactsActions.removeOrganizationDomain).toHaveBeenCalledWith(
      FENNIMOOR,
      "fennimoor.example",
    );
    expect(router.refresh).toHaveBeenCalled();
  });

  it("a new person is created in this organisation", async () => {
    const user = userEvent.setup();
    contactsActions.createContact.mockResolvedValue({ ok: true, id: CLARA });
    render(<OrganizationDetailView organization={ORG_DETAIL} />);
    await user.click(screen.getByRole("button", { name: "Nova pessoa" }));
    const form = screen.getByRole("form", { name: "Nova pessoa em Fennimoor" });
    expect(within(form).queryByLabelText("Organização")).toBeNull();
    await user.type(within(form).getByLabelText("Nome"), "Clara");
    await user.click(within(form).getByRole("button", { name: "Criar" }));
    expect(contactsActions.createContact).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Clara", organization_id: FENNIMOOR }),
    );
  });

  it("deletes after a confirm that says the people stay", async () => {
    const user = userEvent.setup();
    render(<OrganizationDetailView organization={ORG_DETAIL} />);
    await user.click(screen.getByRole("button", { name: "Apagar organização" }));
    expect(window.confirm).toHaveBeenLastCalledWith(expect.stringContaining("As pessoas ficam"));
    expect(contactsActions.deleteOrganization).toHaveBeenCalledWith(FENNIMOOR);
    expect(router.push).toHaveBeenCalledWith("/contactos?tab=organizacoes");
  });
});
