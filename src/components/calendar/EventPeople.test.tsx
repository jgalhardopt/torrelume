/**
 * An agenda event's participants and "Como correu?": people are found and added (never
 * mailed), removed with ×, and once the event is over the meeting form opens prefilled from the
 * event (start, length, title, participants, project) and is linked to it.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const links = {
  listEventLinks: vi.fn(),
  addEventParticipants: vi.fn(),
  removeEventParticipant: vi.fn(),
};
vi.mock("@/actions/crm-links", () => links);
const crm = { searchContacts: vi.fn(), logInteraction: vi.fn() };
vi.mock("@/actions/crm", () => crm);

const { EventPeople, PendingPeople } = await import("./EventPeople");
const { calendarEvent } = await import("./fixtures");

const PROJECT = "11111111-1111-4111-8111-111111111111";
const TOMAS = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Tomas Fennimoor",
  job_title: null,
  organization_name: "Fennimoor",
  email: "tomas@fennimoor.example",
};
const CLARA = { ...TOMAS, id: "33333333-3333-4333-8333-333333333333", name: "Clara", email: null };
const PAST = calendarEvent({ project_id: PROJECT });
const AFTER = new Date("2026-12-09T12:00:00Z");
const DURING = new Date("2026-12-09T10:30:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  links.listEventLinks.mockResolvedValue({ ok: true, participants: [TOMAS], meetings: [] });
  links.addEventParticipants.mockResolvedValue({ ok: true });
  links.removeEventParticipant.mockResolvedValue({ ok: true });
  crm.searchContacts.mockResolvedValue({ ok: true, contacts: [TOMAS, CLARA] });
  crm.logInteraction.mockResolvedValue({ ok: true, id: "i1", taskId: null });
});

describe("EventPeople", () => {
  it("lists, adds (people already there are not offered) and removes participants", async () => {
    const user = userEvent.setup();
    render(<EventPeople event={PAST} projects={[]} now={DURING} />);
    const list = await screen.findByRole("list", { name: "Participantes" });
    expect(list).toHaveTextContent("Tomas Fennimoor · Fennimoor");
    expect(screen.getByText(/não recebem o convite/)).toBeInTheDocument();

    await user.type(screen.getByLabelText("Juntar pessoa"), "a");
    const found = await screen.findByRole("list", { name: "Pessoas encontradas" });
    expect(within(found).queryByText(/Tomas Fennimoor/)).not.toBeInTheDocument();
    await user.click(within(found).getByRole("button", { name: "+ Clara · Fennimoor" }));
    await waitFor(() =>
      expect(links.addEventParticipants).toHaveBeenCalledWith(PAST.id, [CLARA.id]),
    );

    await user.click(screen.getByRole("button", { name: "Tirar Tomas Fennimoor" }));
    await waitFor(() =>
      expect(links.removeEventParticipant).toHaveBeenCalledWith(PAST.id, TOMAS.id),
    );
  });

  it("offers 'Como correu?' only once the event is over", async () => {
    const { unmount } = render(<EventPeople event={PAST} projects={[]} now={DURING} />);
    await screen.findByRole("list", { name: "Participantes" });
    expect(screen.queryByRole("button", { name: "Como correu?" })).not.toBeInTheDocument();
    unmount();
    render(<EventPeople event={PAST} projects={[]} now={AFTER} />);
    expect(await screen.findByRole("button", { name: "Como correu?" })).toBeInTheDocument();
  });

  it("an all-day event is over only after its last day", async () => {
    const day = calendarEvent({
      all_day: true,
      starts_at: "2026-12-09T00:00:00.000Z",
      ends_at: "2026-12-09T00:00:00.000Z",
    });
    render(<EventPeople event={day} projects={[]} now={new Date("2026-12-09T20:00:00Z")} />);
    await screen.findByRole("list", { name: "Participantes" });
    expect(screen.queryByRole("button", { name: "Como correu?" })).not.toBeInTheDocument();
  });

  it("logs the meeting prefilled from the event and linked to it", async () => {
    const user = userEvent.setup();
    render(
      <EventPeople event={PAST} projects={[{ id: PROJECT, name: "Fennimoor" }]} now={AFTER} />,
    );
    await user.click(await screen.findByRole("button", { name: "Como correu?" }));
    const form = screen.getByRole("form", { name: "Registar conversa" });
    expect(within(form).getByLabelText("Duração (min)")).toHaveValue(60);
    expect(within(form).getByLabelText("Assunto")).toHaveValue("Reunião com o contabilista");
    // One project: a chip, already chosen from the event.
    expect(within(form).getByRole("button", { name: "Fennimoor" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await user.type(within(form).getByLabelText("Resumo"), "Correu bem.");
    await user.click(within(form).getByRole("button", { name: "Guardar" }));
    await waitFor(() =>
      expect(crm.logInteraction).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: "meeting",
          duration_min: 60,
          occurred_at: "2026-12-09T10:00:00.000Z",
          project_id: PROJECT,
          calendar_event_id: PAST.id,
          contact_ids: [TOMAS.id],
          summary_md: "Correu bem.",
        }),
      ),
    );
    expect(await screen.findByText("Reunião registada.")).toBeInTheDocument();
  });

  it("shows what was logged instead of asking again", async () => {
    links.listEventLinks.mockResolvedValue({
      ok: true,
      participants: [TOMAS],
      meetings: [
        {
          id: "m1",
          occurred_at: PAST.starts_at,
          subject: null,
          summary_md: "Fechado.",
          project_id: PROJECT,
        },
      ],
    });
    render(<EventPeople event={PAST} projects={[]} now={AFTER} />);
    expect(await screen.findByTestId("event-meeting")).toHaveTextContent("Registado");
    expect(screen.queryByRole("button", { name: "Como correu?" })).not.toBeInTheDocument();
  });
});

describe("PendingPeople", () => {
  it("keeps the choice for a new event", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<PendingPeople people={[]} onChange={onChange} />);
    await user.type(screen.getByLabelText("Juntar pessoa"), "tomas");
    await user.click(await screen.findByRole("button", { name: "+ Tomas Fennimoor · Fennimoor" }));
    expect(onChange).toHaveBeenCalledWith([TOMAS]);
  });
});

describe("Como correu? with many projects", () => {
  it("offers them as a select, starting at the event's", async () => {
    const user = userEvent.setup();
    const projects = Array.from({ length: 8 }, (_, i) => ({
      id: `0000000${i}-0000-4000-8000-000000000000`,
      name: `P${i}`,
    }));
    projects.push({ id: PROJECT, name: "Fennimoor" });
    render(<EventPeople event={PAST} projects={projects} now={AFTER} />);
    await user.click(await screen.findByRole("button", { name: "Como correu?" }));
    expect(screen.getByLabelText("Projeto")).toHaveValue(PROJECT);
  });
});
