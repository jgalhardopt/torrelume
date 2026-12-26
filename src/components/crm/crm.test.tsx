import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ConversationRow, ProjectPerson } from "@/actions/crm";

const actions = vi.hoisted(() => ({
  listProjectPeople: vi.fn(),
  listProjectConversations: vi.fn(),
  searchContacts: vi.fn(),
  addNewContactToProject: vi.fn(),
  linkContact: vi.fn(),
  unlinkContact: vi.fn(),
  updateContact: vi.fn(),
  updateProjectContact: vi.fn(),
  logInteraction: vi.fn(),
  updateInteraction: vi.fn(),
  deleteInteraction: vi.fn(),
}));
vi.mock("@/actions/crm", () => actions);

const { LogInteractionForm } = await import("./LogInteractionForm");
const { ProjectCrm } = await import("./ProjectCrm");

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TOMAS = "22222222-2222-4222-8222-222222222222";
const CLARA = "33333333-3333-4333-8333-333333333333";

const person = (over: Partial<ProjectPerson> = {}): ProjectPerson => ({
  contact_id: TOMAS,
  name: "Tomas Fennimoor",
  job_title: "Gerente",
  organization: { id: "o", name: "Fennimoor Ferries" },
  phones: ["+351 912 345 678"],
  emails: [{ email: "tomas@fennimoor.example", is_primary: true }],
  role: "cliente",
  is_primary: true,
  archived: false,
  ...over,
});

const talk = (over: Partial<ConversationRow> = {}): ConversationRow => ({
  id: "t1",
  kind: "call",
  direction: "out",
  occurred_at: "2026-12-09T10:00:00Z",
  duration_min: 12,
  outcome: "connected",
  subject: null,
  summary_md: "Fica de mandar o orçamento.",
  ai_summary_md: null,
  next_step: "Rever orçamento",
  next_step_due: "2026-12-12",
  follow_up_task_id: "task",
  mail_from: null,
  source: "text",
  created_by: "owner",
  people: [{ id: TOMAS, name: "Tomas Fennimoor" }],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  actions.logInteraction.mockResolvedValue({ ok: true, id: "i", taskId: null });
  actions.searchContacts.mockResolvedValue({ ok: true, contacts: [] });
});

describe("LogInteractionForm", () => {
  const NOW = new Date("2026-12-10T15:30:00Z");

  it("a call by default: direction and outcome chips, the only person ticked, sent as typed", async () => {
    const user = userEvent.setup();
    const onSaved = vi.fn();
    render(
      <LogInteractionForm
        projectId={PROJECT}
        people={[person()]}
        onSaved={onSaved}
        onCancel={() => {}}
        now={NOW}
      />,
    );
    expect(screen.getByRole("button", { name: /Chamada/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /Tomas Fennimoor/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await user.click(screen.getByRole("button", { name: /Recebida/ }));
    await user.click(screen.getByRole("button", { name: /Não atendeu/ }));
    await user.type(screen.getByLabelText("Duração (min)"), "3");
    await user.type(screen.getByLabelText("Resumo"), "Deixei recado.");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(actions.logInteraction).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "call",
        direction: "in",
        outcome: "no_answer",
        duration_min: 3,
        occurred_at: "2026-12-10T15:30:00.000Z",
        summary_md: "Deixei recado.",
        project_id: PROJECT,
        contact_ids: [TOMAS],
        source: "text",
        create_follow_up: false,
      }),
    );
  });

  it("a meeting has no direction or outcome, and none is sent", async () => {
    const user = userEvent.setup();
    render(
      <LogInteractionForm
        projectId={PROJECT}
        people={[]}
        onSaved={() => {}}
        onCancel={() => {}}
        now={NOW}
      />,
    );
    await user.click(screen.getByRole("button", { name: /Reunião/ }));
    expect(screen.queryByText("Sentido")).toBeNull();
    expect(screen.queryByText("Resultado")).toBeNull();
    expect(screen.getByText(/ainda não tem pessoas/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    const sent = actions.logInteraction.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(sent.kind).toBe("meeting");
    expect(sent).not.toHaveProperty("direction");
    expect(sent).not.toHaveProperty("outcome");
  });

  it("the follow-up box waits for a next step; the server's message is shown", async () => {
    const user = userEvent.setup();
    actions.logInteraction.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "Recusado." },
    });
    render(
      <LogInteractionForm
        projectId={PROJECT}
        people={[]}
        onSaved={() => {}}
        onCancel={() => {}}
        now={NOW}
      />,
    );
    const box = screen.getByRole("checkbox", { name: /tarefa de seguimento/ });
    expect(box).toBeDisabled();
    await user.type(screen.getByLabelText("Próximo passo"), "Enviar proposta");
    expect(box).toBeEnabled();
    await user.click(box);
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Recusado.");
    expect(actions.logInteraction).toHaveBeenCalledWith(
      expect.objectContaining({ next_step: "Enviar proposta", create_follow_up: true }),
    );
  });

  it("refuses a duration over a day before calling the server", async () => {
    const user = userEvent.setup();
    render(
      <LogInteractionForm
        projectId={PROJECT}
        people={[]}
        onSaved={() => {}}
        onCancel={() => {}}
        now={NOW}
      />,
    );
    await user.type(screen.getByLabelText("Duração (min)"), "2000");
    expect(screen.getByLabelText("Duração (min)")).toBeInvalid();
    await user.click(screen.getByRole("button", { name: "Guardar" }));
    expect(actions.logInteraction).not.toHaveBeenCalled();
  });
});

describe("ProjectCrm (Pessoas + Conversas)", () => {
  it("lists the people with tap-to-call and the timeline newest first, events included", async () => {
    actions.listProjectPeople.mockResolvedValue({
      ok: true,
      people: [
        person(),
        person({
          contact_id: CLARA,
          name: "Clara",
          is_primary: false,
          role: "contabilista",
          phones: [],
          emails: [],
          organization: null,
          job_title: null,
        }),
      ],
    });
    actions.listProjectConversations.mockResolvedValue({
      ok: true,
      conversations: [
        talk(),
        talk({
          id: "t2",
          kind: "meeting",
          direction: null,
          outcome: null,
          occurred_at: "2026-12-01T10:00:00Z",
          summary_md: null,
          ai_summary_md: "Assunto: obra",
          next_step: null,
          next_step_due: null,
          follow_up_task_id: null,
          created_by: "atlas",
        }),
      ],
      events: [
        {
          id: "e1",
          title: "Visita à obra",
          starts_at: "2026-12-05T09:00:00Z",
          ends_at: "2026-12-05T10:00:00Z",
          all_day: false,
          location: "Quillfern",
        },
      ],
    });
    render(<ProjectCrm projectId={PROJECT} />);

    const rows = await screen.findAllByTestId("person-row");
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText("principal")).toBeInTheDocument();
    expect(within(rows[0]!).getByRole("link", { name: "+351 912 345 678" })).toHaveAttribute(
      "href",
      "tel:+351912345678",
    );

    const section = await screen.findByTestId("project-conversations");
    await within(section).findAllByTestId("conversation-row");
    const items = within(section).getAllByRole("listitem");
    expect(items.map((li) => li.textContent)).toEqual([
      expect.stringContaining("Chamada feita · Atendeu · 12 min · Tomas Fennimoor"),
      expect.stringContaining("Visita à obra"),
      expect.stringContaining("por Atlas"),
    ]);
    expect(items[0]).toHaveTextContent("tarefa criada");
  });

  it("adds a new person to the project and reloads", async () => {
    const user = userEvent.setup();
    actions.listProjectPeople.mockResolvedValue({ ok: true, people: [] });
    actions.listProjectConversations.mockResolvedValue({ ok: true, conversations: [], events: [] });
    actions.addNewContactToProject.mockResolvedValue({ ok: true, id: TOMAS });
    render(<ProjectCrm projectId={PROJECT} />);

    await screen.findByText("Ninguém ligado a este projeto.");
    await user.click(screen.getByRole("button", { name: "Adicionar" }));
    const form = screen.getByRole("form", { name: "Nova pessoa" });
    await user.type(within(form).getByLabelText("Nome"), "Tomas Fennimoor");
    await user.type(within(form).getByLabelText("Email"), "tomas@fennimoor.example");
    await user.click(within(form).getByRole("button", { name: "Criar e adicionar" }));

    await waitFor(() =>
      expect(actions.addNewContactToProject).toHaveBeenCalledWith({
        project_id: PROJECT,
        name: "Tomas Fennimoor",
        job_title: "",
        emails: ["tomas@fennimoor.example"],
        phones: [],
        role: "cliente",
        is_primary: true,
      }),
    );
    await waitFor(() => expect(actions.listProjectPeople).toHaveBeenCalledTimes(2));
  });

  it("a failed read is an error with a retry, not an empty list", async () => {
    actions.listProjectPeople.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "Base em baixo." },
    });
    actions.listProjectConversations.mockResolvedValue({ ok: true, conversations: [], events: [] });
    render(<ProjectCrm projectId={PROJECT} />);
    expect(await screen.findByText("Não foi possível ler as pessoas.")).toBeInTheDocument();
    expect(screen.queryByText("Ninguém ligado a este projeto.")).toBeNull();
  });
});
