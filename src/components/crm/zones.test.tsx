/**
 * A person's page and the call form on an English install in New York: days are calendar days (a due
 * date never slips to the day before), times are the instance's.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { asInstance } from "@/test/with-instance";

const logInteraction = vi.fn(async (_input: unknown) => ({ ok: true, id: "i1", taskId: null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/actions/crm", () => ({ logInteraction, deleteInteraction: vi.fn() }));
vi.mock("@/actions/contacts", () => ({}));
vi.mock("@/actions/transcript", () => ({}));

const { ContactDetailView } = await import("./ContactDetailView");
const { LogInteractionForm } = await import("./LogInteractionForm");

const contact = {
  id: "c1",
  name: "Ann",
  job_title: null,
  organization: null,
  phones: [],
  emails: [],
  notes_md: null,
  tags: [],
  archived: false,
  archived_at: null,
  created_by: "owner",
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  projects: [],
  conversations: [
    {
      id: "t1",
      kind: "call",
      direction: "out",
      outcome: null,
      duration_min: null,
      subject: null,
      summary_md: null,
      ai_summary_md: null,
      source: "text",
      mail_from: null,
      created_by: "owner",
      follow_up_task_id: null,
      occurred_at: "2026-12-08T15:00:00Z",
      next_step: "Send the quote",
      next_step_due: "2026-12-10",
      project: null,
      people: [],
      follow_up_open: null,
    },
  ],
} as never;

describe("in New York, in English", () => {
  asInstance({ locale: "en", timeZone: "America/New_York" });

  it("a next step due today is not overdue, and names its own date", () => {
    // 03:00 UTC on the 11th is still the evening of the 10th there.
    render(
      <ContactDetailView
        contact={contact}
        organizations={[]}
        now={new Date("2026-12-11T03:00:00Z")}
      />,
    );
    expect(screen.getAllByText(/by 10 Dec 2026/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Overdue/)).toBeNull();
  });

  it("the form's time is New York time", async () => {
    render(
      <LogInteractionForm
        projectId="22222222-2222-4222-8222-222222222222"
        people={[]}
        initial={{ occurredAt: "2026-12-10T15:30:00Z" } as never}
        onCancel={() => {}}
        onSaved={() => {}}
      />,
    );
    expect(screen.getByLabelText("Day")).toHaveValue("2026-12-10");
    expect(screen.getByLabelText("Time")).toHaveValue("10:30");
    fireEvent.change(screen.getByLabelText("Time"), { target: { value: "09:00" } });
    fireEvent.submit(screen.getByRole("form", { name: "Log conversation" }));
    await waitFor(() => expect(logInteraction).toHaveBeenCalled());
    expect(logInteraction.mock.calls[0]![0]).toMatchObject({
      occurred_at: "2026-12-10T14:00:00.000Z",
    });
  });
});
