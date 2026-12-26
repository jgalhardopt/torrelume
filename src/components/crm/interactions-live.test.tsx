/**
 * "Conversas" follow Atlas's writes: a Realtime change re-reads the list (debounced),
 * and the new row shows "por Atlas" (its `ai_summary_md`, ADR-0027 D5).
 */
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConversationRow } from "@/actions/crm";

vi.mock("@/actions/crm", () => ({
  listProjectConversations: vi.fn(),
  updateInteraction: vi.fn(),
  deleteInteraction: vi.fn(),
  logInteraction: vi.fn(),
}));

const channel = vi.hoisted(() => {
  const ch = {
    calls: [] as { event: string; filter: string; handler: () => void }[],
    on(_type: string, opts: { event: string; filter: string }, handler: () => void) {
      ch.calls.push({ event: opts.event, filter: opts.filter, handler });
      return ch;
    },
    subscribe: vi.fn(() => ch),
  };
  return ch;
});
const removeChannel = vi.hoisted(() => vi.fn(async () => "ok"));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ channel: () => channel, removeChannel }),
}));

const { ProjectConversations } = await import("./ProjectConversations");
const { LIVE_DEBOUNCE_MS, subscribeProjectInteractions } = await import("./useInteractionsLive");

const PROJECT = "11111111-1111-4111-8111-111111111111";

const atlasCall: ConversationRow = {
  id: "t9",
  kind: "call",
  direction: "out",
  occurred_at: "2026-12-10T10:00:00Z",
  duration_min: null,
  outcome: "connected",
  subject: "Orçamento",
  summary_md: null,
  ai_summary_md:
    "Assunto: Orçamento\nO que se falou: prazos\nDecisões: —\nPróximo passo: Tomas manda",
  next_step: "Tomas manda o orçamento",
  next_step_due: null,
  follow_up_task_id: null,
  mail_from: null,
  source: "atlas",
  created_by: "atlas",
  people: [{ id: "r", name: "Tomas" }],
};

beforeEach(() => {
  channel.calls.length = 0;
  channel.subscribe.mockClear();
  removeChannel.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ProjectConversations, live", () => {
  it("re-reads when the project's conversations change and shows Atlas's row as 'por Atlas'", async () => {
    let fire: () => void = () => undefined;
    const unsubscribe = vi.fn();
    const subscribe = vi.fn((projectId: string, onChange: () => void) => {
      expect(projectId).toBe(PROJECT);
      fire = onChange;
      return unsubscribe;
    });
    const load = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, conversations: [], events: [] })
      .mockResolvedValue({ ok: true, conversations: [atlasCall], events: [] });

    const view = render(
      <ProjectConversations
        projectId={PROJECT}
        people={[]}
        loadConversations={load}
        subscribeLive={subscribe}
      />,
    );
    await screen.findByText(/Conversas \(0\)/);
    await act(async () => {
      fire();
    });
    const row = await screen.findByTestId("conversation-row");
    expect(within(row).getByText("por Atlas")).toBeInTheDocument();
    expect(row).toHaveTextContent("Próximo passo: Tomas manda o orçamento");
    expect(load).toHaveBeenCalledTimes(2);

    view.unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe("subscribeProjectInteractions", () => {
  it("listens to INSERT and UPDATE of this project only, and refreshes once per burst", () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const stop = subscribeProjectInteractions(PROJECT, onChange);
    expect(channel.calls.map((c) => [c.event, c.filter])).toEqual([
      ["INSERT", `project_id=eq.${PROJECT}`],
      ["UPDATE", `project_id=eq.${PROJECT}`],
    ]);
    expect(channel.subscribe).toHaveBeenCalledTimes(1);

    // The conversation, then the follow-up link: one read after the burst.
    channel.calls[0]!.handler();
    channel.calls[1]!.handler();
    vi.advanceTimersByTime(LIVE_DEBOUNCE_MS - 1);
    expect(onChange).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onChange).toHaveBeenCalledTimes(1);

    stop();
    channel.calls[0]!.handler();
    vi.advanceTimersByTime(LIVE_DEBOUNCE_MS);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(removeChannel).toHaveBeenCalledTimes(1);
  });
});
