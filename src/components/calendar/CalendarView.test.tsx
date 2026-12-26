/**
 * The page's client half: "Cancelar evento" only after a confirmation, Reenviar
 * on a failed invite, a new event sent in Lisbon time, "Marcar na agenda" opening the form once,
 * cancelled events hidden until asked, and a failed read shown as an error, not an empty agenda.
 * The view switch (Semana, Mês, 7 dias, 30 dias, 3 meses) and the month's arrows.
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CalendarActions } from "./actions";
import { calendarEvent } from "./fixtures";

const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/lib/flags", () => ({ flags: { realtime: false } }));
// The edit dialog's participants read their own rows.
vi.mock("@/actions/crm-links", () => ({
  listEventLinks: vi.fn(async () => ({ ok: true, participants: [], meetings: [] })),
  addEventParticipants: vi.fn(),
  removeEventParticipant: vi.fn(),
}));
vi.mock("@/actions/crm", () => ({ searchContacts: vi.fn(), logInteraction: vi.fn() }));
vi.mock("@/actions/calendar", () => ({
  createCalendarEvent: vi.fn(),
  updateCalendarEvent: vi.fn(),
  cancelCalendarEvent: vi.fn(),
  resendCalendarInvite: vi.fn(),
}));

const { CalendarView } = await import("./CalendarView");

const TODAY = "2026-12-07";
const EVENT = calendarEvent();

function stubs(): CalendarActions & { [K in keyof CalendarActions]: ReturnType<typeof vi.fn> } {
  return {
    create: vi.fn(),
    update: vi.fn(),
    cancel: vi.fn(),
    resend: vi.fn(),
  } as never;
}

function renderView(
  actions: CalendarActions,
  props: Partial<Parameters<typeof CalendarView>[0]> = {},
) {
  return render(
    <CalendarView
      weekStart={TODAY}
      today={TODAY}
      events={[EVENT]}
      projects={[]}
      tasks={[]}
      actions={actions}
      {...props}
    />,
  );
}

beforeEach(() => vi.clearAllMocks());

describe("CalendarView", () => {
  it("shows the event in the week, or in the 30-day list, under its Lisbon day", () => {
    const view = renderView(stubs());
    expect(
      within(screen.getByTestId("week-day-2026-12-09")).getByText("Reunião com o contabilista"),
    ).toBeInTheDocument();
    // One view at a time: the week has no list beside it.
    expect(screen.queryByTestId("agenda-list")).toBeNull();
    view.unmount();

    renderView(stubs(), { vista: "30d" });
    expect(screen.queryByTestId("week-grid")).toBeNull();
    expect(screen.getByRole("heading", { name: "Próximos 30 dias" })).toBeInTheDocument();
    const agenda = screen.getByTestId("agenda-list");
    expect(within(agenda).getByText("Quarta-feira, 9 dez")).toBeInTheDocument();
    expect(within(agenda).getByText("Convite enviado")).toBeInTheDocument();
  });

  it("without a calendar mail server it is an agenda: no word about invitations", async () => {
    const actions = stubs();
    const failed = calendarEvent({ invite_status: "failed", invite_error: "sem configuração" });
    renderView(actions, { vista: "30d", events: [failed], invites: false });
    expect(screen.getByText("Os teus eventos.")).toBeInTheDocument();
    expect(screen.queryByTestId("invite-status")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Novo evento" }));
    const dialog = screen.getByRole("dialog", { name: "Novo evento" });
    expect(within(dialog).queryByText(/convite segue/)).toBeNull();
  });

  it("only today says that nothing is scheduled today", () => {
    renderView(stubs(), { events: [] });
    expect(screen.getAllByText("Nada marcado hoje.")).toHaveLength(1);
    expect(
      within(screen.getByTestId(`week-day-${TODAY}`)).getByText("Nada marcado hoje."),
    ).toBeInTheDocument();
  });

  it("cancels only after the confirmation; «Manter evento» goes back without cancelling", async () => {
    const actions = stubs();
    actions.cancel.mockResolvedValue({
      ok: true,
      event: { ...EVENT, status: "cancelled", sequence: 1 },
      invite: { ok: true, method: "CANCEL", messageId: "<m>" },
    });
    renderView(actions, { vista: "30d" });

    await userEvent.click(
      within(screen.getByTestId("agenda-list")).getByRole("button", { name: "Editar" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Cancelar evento" }));
    const confirm = screen.getByRole("alertdialog", { name: "Cancelar evento" });
    expect(within(confirm).getByText("Cancelar este evento?")).toBeInTheDocument();

    await userEvent.click(within(confirm).getByRole("button", { name: "Manter evento" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Editar evento" })).toBeInTheDocument();
    expect(actions.cancel).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Cancelar evento" }));
    await userEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancelar evento" }),
    );
    expect(actions.cancel).toHaveBeenCalledWith(EVENT.id);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    // Cancelled events are hidden until the chip asks for them.
    expect(screen.queryByTestId("agenda-event")).toBeNull();
    expect(screen.getByTestId("agenda-empty")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Cancelados/ }));
    expect(screen.getByTestId("agenda-event")).toHaveTextContent("(cancelado)");
  });

  it("resends a failed invite from the agenda and shows the new state", async () => {
    const actions = stubs();
    const failed = { ...EVENT, invite_status: "failed", invite_error: "SMTP 535" };
    actions.resend.mockResolvedValue({
      ok: true,
      event: { ...failed, invite_status: "sent", invite_error: null },
      invite: { ok: true, method: "REQUEST", messageId: "<m>" },
    });
    renderView(actions, { vista: "30d", events: [failed] });

    const agenda = screen.getByTestId("agenda-list");
    expect(within(agenda).getByText("Falhou")).toBeInTheDocument();
    await userEvent.click(within(agenda).getByRole("button", { name: "Reenviar" }));
    expect(actions.resend).toHaveBeenCalledWith(EVENT.id);
    await waitFor(() => expect(within(agenda).getByText("Convite enviado")).toBeInTheDocument());
    expect(within(agenda).queryByRole("button", { name: "Reenviar" })).toBeNull();
  });

  it("creates an event in Lisbon time and shows the server's refusal in the form", async () => {
    const actions = stubs();
    actions.create.mockResolvedValueOnce({
      ok: false,
      error: {
        code: "internal_error",
        message: "Não foi possível guardar o evento. Tenta de novo.",
      },
    });
    renderView(actions, { vista: "30d", events: [] });
    expect(screen.getByTestId("agenda-empty")).toHaveTextContent(
      "Nada marcado nos próximos 30 dias",
    );

    await userEvent.click(screen.getAllByRole("button", { name: "Novo evento" })[0]!);
    const dialog = screen.getByRole("dialog", { name: "Novo evento" });
    await userEvent.type(within(dialog).getByLabelText("Título"), "Almoço");
    await userEvent.click(within(dialog).getByRole("button", { name: "Criar evento" }));

    expect(actions.create).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Almoço",
        starts_at: "2026-12-07T09:00:00.000Z",
        ends_at: "2026-12-07T10:00:00.000Z",
        all_day: false,
        timezone: "Europe/Lisbon",
      }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Não foi possível guardar o evento.",
    );
  });

  it("«Marcar na agenda» opens the form with the task once and drops ?task= from the URL", async () => {
    const task = {
      id: "33333333-0000-4000-8000-000000000001",
      title: "Enviar a proposta",
      project_id: "11111111-0000-4000-8000-000000000001",
    };
    const actions = stubs();
    actions.create.mockResolvedValue({ ok: true, event: EVENT, invite: null });
    const projects = [{ id: task.project_id, name: "Studio site" }];
    const view = renderView(actions, { prefillTask: task, weekParam: "2026-12-07", projects });

    // The server re-renders without `?task=`: the open form still names the task.
    view.rerender(
      <CalendarView
        weekStart={TODAY}
        today={TODAY}
        events={[EVENT]}
        projects={projects}
        tasks={[]}
        prefillTask={null}
        weekParam="2026-12-07"
        actions={actions}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "Novo evento" });
    expect(within(dialog).getByLabelText("Título")).toHaveValue("Enviar a proposta");
    expect(within(dialog).getByLabelText("Projeto")).toHaveValue(task.project_id);
    expect(within(dialog).getByTestId("event-task")).toHaveTextContent("Enviar a proposta");
    expect(router.replace).toHaveBeenCalledWith("/calendario?semana=2026-12-07", { scroll: false });

    await userEvent.click(within(dialog).getByRole("button", { name: "Criar evento" }));
    expect(actions.create).toHaveBeenCalledWith(
      expect.objectContaining({ task_id: task.id, project_id: task.project_id }),
    );
  });

  it("writes a new event's participants once it exists, never in the invitation", async () => {
    const { searchContacts } = await import("@/actions/crm");
    vi.mocked(searchContacts).mockResolvedValue({
      ok: true,
      contacts: [
        { id: "c1", name: "Tomas", job_title: null, organization_name: null, email: null },
      ],
    });
    const actions = stubs();
    actions.create.mockResolvedValue({ ok: true, event: EVENT, invite: null });
    const addParticipants = vi.fn().mockResolvedValue({ ok: true });
    renderView(actions, { addParticipants });
    await userEvent.click(screen.getAllByRole("button", { name: "Novo evento" })[0]!);
    const dialog = screen.getByRole("dialog", { name: "Novo evento" });
    await userEvent.type(within(dialog).getByLabelText("Título"), "Reunião");
    await userEvent.type(within(dialog).getByLabelText("Juntar pessoa"), "tomas");
    await userEvent.click(await within(dialog).findByRole("button", { name: "+ Tomas" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Criar evento" }));
    await waitFor(() => expect(addParticipants).toHaveBeenCalledWith(EVENT.id, ["c1"]));
    expect(actions.create).toHaveBeenCalledWith(
      expect.not.objectContaining({ contact_ids: expect.anything() }),
    );
  });

  it("a failed read is an error with a retry, not an empty agenda", async () => {
    renderView(stubs(), {
      vista: "30d",
      events: [],
      loadError: "Não foi possível ler a agenda.",
    });
    expect(screen.getByRole("alert")).toHaveTextContent("Não foi possível ler a agenda.");
    expect(screen.queryByTestId("agenda-empty")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(router.refresh).toHaveBeenCalled();
  });

  it("moves a week at a time and back to today through the URL", async () => {
    renderView(stubs());
    await userEvent.click(screen.getByRole("button", { name: "Semana seguinte" }));
    expect(router.push).toHaveBeenCalledWith("/calendario?semana=2026-12-14", { scroll: false });
    await userEvent.click(screen.getByRole("button", { name: "Semana anterior" }));
    expect(router.push).toHaveBeenCalledWith("/calendario?semana=2026-11-30", { scroll: false });
    await userEvent.click(screen.getByRole("button", { name: "Hoje" }));
    expect(router.push).toHaveBeenCalledWith("/calendario", { scroll: false });
  });

  it("switches between the five views by link, the current one marked", () => {
    renderView(stubs(), { vista: "mes", month: "2026-12" });
    const group = screen.getByRole("group", { name: "Vista" });
    const links = within(group).getAllByRole("link");
    expect(links.map((link) => link.textContent)).toEqual([
      "Semana",
      "Mês",
      "7 dias",
      "30 dias",
      "3 meses",
    ]);
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/calendario",
      "/calendario?vista=mes",
      "/calendario?vista=7d",
      "/calendario?vista=30d",
      "/calendario?vista=90d",
    ]);
    expect(within(group).getByRole("link", { name: "Mês" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(group).getByRole("link", { name: "Semana" })).not.toHaveAttribute("aria-current");
    expect(screen.getByTestId("month-grid")).toBeInTheDocument();
    expect(screen.queryByTestId("week-grid")).toBeNull();
  });

  it("moves a month at a time, December to January, and back to this month", async () => {
    renderView(stubs(), { vista: "mes", month: "2026-12" });
    expect(screen.getByRole("heading", { name: "Dezembro de 2026" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Mês seguinte" }));
    expect(router.push).toHaveBeenCalledWith("/calendario?vista=mes&mes=2027-01", {
      scroll: false,
    });
    await userEvent.click(screen.getByRole("button", { name: "Mês anterior" }));
    expect(router.push).toHaveBeenCalledWith("/calendario?vista=mes&mes=2026-11", {
      scroll: false,
    });
    await userEvent.click(screen.getByRole("button", { name: "Hoje" }));
    expect(router.push).toHaveBeenCalledWith("/calendario?vista=mes", { scroll: false });
  });

  it("says so when the month or the next 7 days or 3 months have nothing", () => {
    const view = renderView(stubs(), { vista: "mes", month: "2027-02", events: [] });
    expect(screen.getByTestId("grid-empty")).toHaveTextContent(
      "Nada marcado em fevereiro de 2027.",
    );
    view.unmount();
    const week = renderView(stubs(), { vista: "7d", events: [] });
    expect(screen.getByTestId("agenda-empty")).toHaveTextContent(
      "Nada marcado nos próximos 7 dias",
    );
    week.unmount();
    renderView(stubs(), { vista: "90d", events: [] });
    expect(screen.getByRole("heading", { name: "Próximos 3 meses" })).toBeInTheDocument();
    expect(screen.getByTestId("agenda-empty")).toHaveTextContent(
      "Nada marcado nos próximos 3 meses",
    );
  });

  it("opens an event from the month and keeps the month when ?task= is dropped", async () => {
    const task = { id: "33333333-0000-4000-8000-000000000002", title: "Ligar", project_id: null };
    renderView(stubs(), {
      vista: "mes",
      month: "2026-12",
      monthParam: "2026-12",
      prefillTask: task,
    });
    expect(router.replace).toHaveBeenCalledWith("/calendario?vista=mes&mes=2026-12", {
      scroll: false,
    });
    await userEvent.click(screen.getByRole("button", { name: "Fechar" }));
    await userEvent.click(
      within(screen.getByTestId("month-day-2026-12-09")).getByRole("button", {
        name: /Reunião com o contabilista/,
      }),
    );
    expect(screen.getByRole("dialog", { name: "Editar evento" })).toBeInTheDocument();
  });
});
