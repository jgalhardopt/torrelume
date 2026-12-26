/**
 * The event form: an end before the start is refused in place, "Dia inteiro"
 * hides the times, and what goes to the server is Lisbon time whatever zone the browser is in.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { EventForm } from "./EventForm";
import { calendarEvent } from "./fixtures";
import { emptyForm, formFromEvent, toCreateInput, toPatch, validateForm } from "./form-model";

const PROJECTS = [{ id: "11111111-0000-4000-8000-000000000001", name: "Studio site" }];

function renderForm(onSubmit = vi.fn()) {
  render(
    <EventForm
      mode="create"
      initial={emptyForm("2026-12-09")}
      projects={PROJECTS}
      tasks={[]}
      onSubmit={onSubmit}
      onClose={vi.fn()}
    />,
  );
  return onSubmit;
}

describe("EventForm", () => {
  it("refuses an end before the start, on the end field, and sends nothing", async () => {
    const onSubmit = renderForm();
    await userEvent.type(screen.getByLabelText("Título"), "Dentista");
    fireEvent.change(screen.getByLabelText("Início"), { target: { value: "11:00" } });
    fireEvent.change(screen.getByLabelText("Fim"), { target: { value: "10:30" } });
    await userEvent.click(screen.getByRole("button", { name: "Criar evento" }));

    expect(screen.getByText("O fim tem de ser depois do início.")).toBeInTheDocument();
    expect(screen.getByLabelText("Fim")).toHaveAttribute("aria-invalid", "true");
    expect(onSubmit).not.toHaveBeenCalled();

    // Fixing it clears the message and the form goes out.
    fireEvent.change(screen.getByLabelText("Fim"), { target: { value: "12:00" } });
    expect(screen.queryByText("O fim tem de ser depois do início.")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Criar evento" }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Dentista", startTime: "11:00", endTime: "12:00" }),
    );
  });

  it("says beside a chosen reminder that this server would not send it", async () => {
    render(
      <EventForm
        mode="create"
        initial={emptyForm("2026-12-09")}
        projects={[]}
        tasks={[]}
        remindWarning="Nenhum lembrete é enviado."
        onSubmit={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByText("Nenhum lembrete é enviado.")).toBeNull();
    await userEvent.selectOptions(screen.getByLabelText("Lembrete"), "30");
    expect(screen.getByText("Nenhum lembrete é enviado.")).toBeInTheDocument();
  });

  it("asks for a title", async () => {
    const onSubmit = renderForm();
    await userEvent.click(screen.getByRole("button", { name: "Criar evento" }));
    expect(screen.getByText("Escreve um título.")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("«Dia inteiro» hides the times and sends an all-day event", async () => {
    const onSubmit = renderForm();
    expect(screen.getByLabelText("Início")).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Dia inteiro"));
    expect(screen.queryByLabelText("Início")).toBeNull();
    expect(screen.queryByLabelText("Fim")).toBeNull();
    expect(screen.queryByTestId("event-times")).toBeNull();

    await userEvent.type(screen.getByLabelText("Título"), "Feriado");
    await userEvent.click(screen.getByRole("button", { name: "Criar evento" }));
    const values = onSubmit.mock.calls[0]![0];
    expect(values.allDay).toBe(true);
    expect(toCreateInput(values)).toMatchObject({
      all_day: true,
      starts_at: "2026-12-09",
      ends_at: "2026-12-09",
    });
  });

  it("an all-day event over several days refuses a last day before the first", async () => {
    const onSubmit = renderForm();
    await userEvent.type(screen.getByLabelText("Título"), "Viagem");
    await userEvent.click(screen.getByLabelText("Dia inteiro"));
    await userEvent.click(screen.getByRole("button", { name: "Termina noutro dia" }));
    fireEvent.change(screen.getByLabelText("Último dia"), { target: { value: "2026-12-08" } });
    await userEvent.click(screen.getByRole("button", { name: "Criar evento" }));
    expect(screen.getByText("O último dia é antes do primeiro.")).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("form-model", () => {
  it("turns Lisbon wall time into instants, also on the change days", () => {
    const spring = { ...emptyForm("2026-03-29"), title: "x", startTime: "09:00", endTime: "10:00" };
    expect(toCreateInput(spring)).toMatchObject({
      starts_at: "2026-03-29T08:00:00.000Z",
      ends_at: "2026-03-29T09:00:00.000Z",
      timezone: "Europe/Lisbon",
      remind_minutes_before: null,
    });
    const autumn = { ...emptyForm("2026-10-25"), title: "x", startTime: "00:30", endTime: "02:00" };
    expect(toCreateInput(autumn)).toMatchObject({
      starts_at: "2026-10-24T23:30:00.000Z",
      ends_at: "2026-10-25T02:00:00.000Z",
    });
  });

  it("an end at the same time as the start is refused; past midnight needs a later end day", () => {
    const same = { ...emptyForm("2026-12-09"), title: "x", startTime: "10:00", endTime: "10:00" };
    expect(validateForm(same).endTime).toBe("O fim tem de ser depois do início.");
    const overnight = { ...same, startTime: "22:00", endTime: "02:00", endDate: "2026-12-10" };
    expect(validateForm(overnight)).toEqual({});
  });

  it("an edit sends only what changed, and nothing when nothing did", () => {
    const event = calendarEvent({
      location: "Faro",
      remind_at: "2026-12-09T08:00:00.000Z", // 120 min: a lead time the list does not offer
    });
    const values = formFromEvent(event);
    expect(values).toMatchObject({ date: "2026-12-09", startTime: "10:00", remind: "120" });
    expect(toPatch(event, values)).toBeNull();
    expect(toPatch(event, { ...values, title: "Outra" })).toEqual({ title: "Outra" });
    expect(toPatch(event, { ...values, location: "" })).toEqual({ location: null });
    expect(toPatch(event, { ...values, endTime: "11:30" })).toEqual({
      starts_at: "2026-12-09T10:00:00.000Z",
      ends_at: "2026-12-09T11:30:00.000Z",
      all_day: false,
    });
    expect(toPatch(event, { ...values, remind: "" })).toEqual({ remind_minutes_before: null });
  });
});
