/**
 * The project timeline with linked emails and logged agenda meetings: an email shows its
 * sender and "Abrir no Correio" (by interaction, so Correio finds it again by its Message-ID) and
 * "Desassociar"; an event whose meeting was logged shows once; the project picker puts the
 * suggestions first.
 */
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ConversationRow } from "@/actions/crm";

vi.mock("@/actions/crm", () => ({
  listProjectConversations: vi.fn(),
  logInteraction: vi.fn(),
  updateInteraction: vi.fn(),
  deleteInteraction: vi.fn(),
}));

const { ProjectConversations } = await import("./ProjectConversations");
const { ProjectPicker } = await import("./ProjectPicker");

const PROJECT = "11111111-1111-4111-8111-111111111111";
const EVENT = "22222222-2222-4222-8222-222222222222";
const OTHER_EVENT = "33333333-3333-4333-8333-333333333333";

const row = (over: Partial<ConversationRow>): ConversationRow => ({
  id: "t1",
  kind: "call",
  direction: "out",
  occurred_at: "2026-12-09T10:00:00Z",
  duration_min: null,
  outcome: null,
  subject: null,
  summary_md: null,
  ai_summary_md: null,
  next_step: null,
  next_step_due: null,
  follow_up_task_id: null,
  mail_from: null,
  source: "text",
  created_by: "owner",
  people: [],
  ...over,
});

const event = (id: string, title: string) => ({
  id,
  title,
  starts_at: "2026-12-08T10:00:00Z",
  ends_at: "2026-12-08T11:00:00Z",
  all_day: false,
  location: null,
});

beforeEach(() => vi.clearAllMocks());

describe("ProjectConversations with links", () => {
  it("a linked email opens in Correio and is unlinked, not deleted", async () => {
    const load = vi.fn().mockResolvedValue({
      ok: true,
      conversations: [
        row({
          id: "mail-1",
          kind: "email",
          direction: "in",
          subject: "Orçamento",
          mail_from: "tomas@fennimoor.example",
          mail_account_id: "acc",
          source: "mail",
        }),
        row({ id: "mail-2", kind: "email", direction: "in", mail_account_id: null }),
      ],
      events: [],
    });
    render(<ProjectConversations projectId={PROJECT} people={[]} loadConversations={load} />);
    const [first, second] = await screen.findAllByTestId("conversation-row");
    expect(first).toHaveTextContent("Email recebido");
    expect(first).toHaveTextContent("tomas@fennimoor.example");
    expect(within(first!).getByRole("link", { name: "Abrir no Correio" })).toHaveAttribute(
      "href",
      "/correio?interacao=mail-1",
    );
    expect(within(first!).getByRole("button", { name: "Desassociar" })).toBeInTheDocument();
    // Its account was removed from Correio: nothing to open.
    expect(within(second!).queryByRole("link", { name: "Abrir no Correio" })).toBeNull();
  });

  it("an agenda event whose meeting was logged shows once, as the meeting", async () => {
    const load = vi.fn().mockResolvedValue({
      ok: true,
      conversations: [row({ kind: "meeting", direction: null, calendar_event_id: EVENT })],
      events: [event(EVENT, "Reunião de obra"), event(OTHER_EVENT, "Visita")],
    });
    render(<ProjectConversations projectId={PROJECT} people={[]} loadConversations={load} />);
    const events = await screen.findAllByTestId("conversation-event");
    expect(events).toHaveLength(1);
    expect(events[0]).toHaveTextContent("Visita");
  });
});

describe("ProjectPicker", () => {
  it("puts the suggestions first, each with why, and the rest below", () => {
    render(
      <ProjectPicker
        label="Projeto"
        projects={[
          { id: "a", name: "Alfa" },
          { id: "b", name: "Beta" },
        ]}
        suggestions={[
          {
            id: "b",
            name: "Beta",
            reason: "organization",
            via: "Fennimoor",
            primary: false,
            updated_at: "",
          },
        ]}
        value="b"
        onChange={() => {}}
        noneLabel="Triagem (sem projeto)"
      />,
    );
    const select = screen.getByLabelText("Projeto");
    const options = within(select)
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toEqual(["Triagem (sem projeto)", "Beta (via Fennimoor)", "Alfa"]);
  });
});
