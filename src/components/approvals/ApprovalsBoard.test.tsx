import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const decideTaskApproval = vi.fn();
vi.mock("@/actions/approvals", () => ({ decideTaskApproval }));

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

/** The board subscribes to `approvals` changes; the harness records each handler. */
const createClient = vi.fn();
vi.mock("@/lib/supabase/client", () => ({ createClient }));
/** `null` = the fake client has no auth API (join at once); a promise = the join waits for it. */
const ensureRealtimeAuth = vi.fn((): Promise<void> | null => null);
vi.mock("@/lib/supabase/realtime-auth", () => ({ ensureRealtimeAuth }));

function mockRealtime() {
  const handlers: Record<string, () => void> = {};
  let onStatus: ((status: string) => void) | undefined;
  const channel = {
    on: vi.fn((_type: string, filter: { event?: string }, handler: () => void) => {
      handlers[filter.event ?? "update"] = handler;
      return channel;
    }),
    subscribe: vi.fn((callback: (status: string) => void) => {
      onStatus = callback;
      return channel;
    }),
  };
  const client = { channel: vi.fn(() => channel), removeChannel: vi.fn() };
  createClient.mockReturnValue(client);
  return { handlers, client, status: (value: string) => onStatus?.(value) };
}

const { ApprovalsBoard } = await import("./ApprovalsBoard");

const ITEM = {
  id: "11111111-1111-4111-8111-111111111111",
  task_id: "22222222-2222-4222-8222-222222222222",
  question: "Publico o site?",
  options: ["approve", "reject"],
  created_at: "2026-09-18T09:00:00.000Z",
  context_md: "O **certificado** está pronto.",
  task_title: "Publicar o site",
  task_priority: "high" as const,
  task_deadline_at: null,
  project_id: "33333333-3333-4333-8333-333333333333",
  project_name: "Obra",
};

beforeEach(() => {
  vi.clearAllMocks();
  ensureRealtimeAuth.mockImplementation(() => null);
  decideTaskApproval.mockResolvedValue({ ok: true });
  mockRealtime();
});

describe("ApprovalsBoard", () => {
  it("counts approval requests, in those words, and the count follows the list", async () => {
    const user = userEvent.setup();
    render(<ApprovalsBoard approvals={[ITEM, { ...ITEM, id: "other-approval" }]} />);
    expect(screen.getByTestId("approvals-count")).toHaveTextContent(
      "2 pedidos de aprovação por decidir",
    );
    await user.click(screen.getAllByRole("button", { name: "Aprovar" })[0]!);
    await waitFor(() =>
      expect(screen.getByTestId("approvals-count")).toHaveTextContent(
        "1 pedido de aprovação por decidir",
      ),
    );
  });

  it("approves and removes the card from the list", async () => {
    const user = userEvent.setup();
    render(<ApprovalsBoard approvals={[ITEM]} />);

    await user.click(screen.getByRole("button", { name: "Aprovar" }));

    await waitFor(() =>
      expect(decideTaskApproval).toHaveBeenCalledWith({
        approvalId: ITEM.id,
        decision: "approved",
        answer_md: undefined,
      }),
    );
    expect(await screen.findByTestId("approvals-empty")).toBeInTheDocument();
  });

  it("carries typed text with an approval", async () => {
    const user = userEvent.setup();
    render(<ApprovalsBoard approvals={[ITEM]} />);

    const textarea = screen.getByLabelText(/Resposta a/);
    await user.type(textarea, "A spec do cliente: check-in self-service e pagamentos MB Way.");
    await user.click(screen.getByRole("button", { name: "Aprovar" }));

    await waitFor(() =>
      expect(decideTaskApproval).toHaveBeenCalledWith({
        approvalId: ITEM.id,
        decision: "approved",
        answer_md: "A spec do cliente: check-in self-service e pagamentos MB Way.",
      }),
    );
    expect(await screen.findByTestId("approvals-empty")).toBeInTheDocument();
  });

  it("shows the context as markdown and links to the task", () => {
    render(<ApprovalsBoard approvals={[ITEM]} />);
    expect(screen.getByText("certificado").tagName).toBe("STRONG");
    expect(screen.getByRole("link", { name: ITEM.task_title })).toHaveAttribute(
      "href",
      `/?view=list&project=${ITEM.project_id}&task=${ITEM.task_id}`,
    );
    expect(screen.queryByRole("button", { name: "Mostrar o contexto completo" })).toBeNull();
  });

  it("cuts a long context and opens it on request", async () => {
    const user = userEvent.setup();
    render(
      <ApprovalsBoard approvals={[{ ...ITEM, context_md: "Uma linha longa. ".repeat(60) }]} />,
    );
    const more = screen.getByRole("button", { name: "Mostrar o contexto completo" });
    expect(more).toHaveAttribute("aria-expanded", "false");
    await user.click(more);
    expect(screen.getByRole("button", { name: "Mostrar menos" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("answers with the agent's own option, and offers no bare approval", async () => {
    const user = userEvent.setup();
    render(<ApprovalsBoard approvals={[{ ...ITEM, options: ["Calma", "Viva"] }]} />);
    expect(screen.queryByRole("button", { name: "Aprovar" })).toBeNull();

    await user.type(screen.getByLabelText(/Resposta a/), "só na sala 3");
    await user.click(screen.getByRole("button", { name: "Calma" }));

    await waitFor(() =>
      expect(decideTaskApproval).toHaveBeenCalledWith({
        approvalId: ITEM.id,
        decision: "answered",
        answer_md: "Calma\n\nsó na sala 3",
      }),
    );
    expect(await screen.findByTestId("approvals-empty")).toBeInTheDocument();
  });

  it("refuses to answer with an empty textarea", async () => {
    const user = userEvent.setup();
    render(<ApprovalsBoard approvals={[ITEM]} />);

    await user.click(screen.getByRole("button", { name: "Responder" }));

    expect(decideTaskApproval).not.toHaveBeenCalled();
    expect(screen.getByTestId("approval-card")).toBeInTheDocument();
  });

  it("keeps the card when the decision fails", async () => {
    const user = userEvent.setup();
    decideTaskApproval.mockResolvedValue({
      ok: false,
      error: { code: "conflict", message: "Esta aprovação já foi decidida." },
    });
    render(<ApprovalsBoard approvals={[ITEM]} />);

    await user.click(screen.getByRole("button", { name: "Rejeitar" }));

    await waitFor(() => expect(decideTaskApproval).toHaveBeenCalled());
    expect(screen.getByTestId("approval-card")).toBeInTheDocument();
  });

  it("shows the empty state when nothing is pending", () => {
    render(<ApprovalsBoard approvals={[]} />);
    expect(screen.getByTestId("approvals-empty")).toBeInTheDocument();
  });

  it("re-fetches the page when an approval is inserted or updated elsewhere", async () => {
    const { handlers } = mockRealtime();
    render(<ApprovalsBoard approvals={[ITEM]} />);

    act(() => handlers["INSERT"]?.());
    expect(refresh).toHaveBeenCalledTimes(1);

    act(() => handlers["UPDATE"]?.());
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  // The join waits for the session. A board unmounted before it settles (StrictMode's
  // first run; leaving the page while the token refreshes) must leave no channel behind.
  it("unmounted before the session check settles, it never opens a channel", async () => {
    let settle: () => void = () => undefined;
    ensureRealtimeAuth.mockImplementation(() => new Promise<void>((resolve) => (settle = resolve)));
    const { client } = mockRealtime();

    const { unmount } = render(<ApprovalsBoard approvals={[ITEM]} />);
    expect(client.channel).not.toHaveBeenCalled();
    unmount();

    await act(async () => settle());
    expect(client.channel).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("mounted when the session check settles, it joins, re-reads on join, and leaves on unmount", async () => {
    let settle: () => void = () => undefined;
    ensureRealtimeAuth.mockImplementation(() => new Promise<void>((resolve) => (settle = resolve)));
    const { client, handlers, status } = mockRealtime();

    const { unmount } = render(<ApprovalsBoard approvals={[ITEM]} />);
    await act(async () => settle());
    expect(client.channel).toHaveBeenCalledTimes(1);

    act(() => status("SUBSCRIBED"));
    expect(refresh).toHaveBeenCalledTimes(1);

    unmount();
    expect(client.removeChannel).toHaveBeenCalledTimes(1);
    // Late deliveries on the removed channel do nothing.
    act(() => handlers["INSERT"]?.());
    act(() => status("SUBSCRIBED"));
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
