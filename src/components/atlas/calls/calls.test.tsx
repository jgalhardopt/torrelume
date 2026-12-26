/**
 * ADR-0029 D5, A1 (1), A1 (4): "Chamadas": the list, one call (the mail redaction
 * markers shown exactly as stored, nothing else), and the delete dialog with its refusal.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const replace = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, refresh, push: vi.fn() }),
}));
// The default action is the real server action (Supabase, next/headers); the tests inject theirs.
vi.mock("@/actions/atlas-calls", () => ({ deleteAtlasCall: vi.fn() }));

const { CallsList } = await import("./CallsList");
const { CallDetail } = await import("./CallDetail");
const { DeleteCall } = await import("./DeleteCall");

import type { CallDetailView, CallListItem } from "@/lib/voice/calls-view";

const CALL = "33333333-3333-4333-8333-333333333333";
const MARKER = "[Atlas leu 2 emails — Clara Nunes: «Fatura de novembro» — texto não guardado]";

const ITEM: CallListItem = {
  id: CALL,
  startedAt: "2026-12-12T10:00:00Z",
  endedAt: "2026-12-12T10:02:02Z",
  seconds: 122,
  endReason: "hangup",
  costEur: 0.021,
  costEstimated: false,
  toolCount: 3,
  excerpt: "Criada a tarefa Ligar à Clara.",
};

const DETAIL: CallDetailView = {
  ...ITEM,
  model: "gemini-4-live",
  maxSeconds: 1800,
  inputTokens: 12345,
  outputTokens: 678,
  limits: {
    call_minutes: 30,
    day_minutes: 120,
    month_eur: 30,
    day_seconds_left: 5400,
    month_eur_left: 28.5,
    require_tap: false,
  },
  summaryMd: "Criada a tarefa **Ligar à Clara**. Houve leitura de correio.",
  summarySentAt: "2026-12-12T10:02:10Z",
  transcript: [
    { seq: 1, role: "user", text: "Lê-me o correio da Clara.", at: "2026-12-12T10:00:05Z" },
    {
      seq: 2,
      role: "atlas",
      text: MARKER,
      at: "2026-12-12T10:00:40Z",
      handoff_id: "h1",
      redacted: true,
    },
    {
      seq: 3,
      role: "user",
      text: "Cria uma tarefa para ligar à Clara.",
      at: "2026-12-12T10:01:00Z",
    },
    {
      seq: 4,
      role: "atlas",
      text: "Crio a tarefa «Ligar à Clara» no torrelume. Confirmas?",
      at: "2026-12-12T10:01:05Z",
    },
  ],
  transcriptTruncated: false,
  tools: [
    { at: "2026-12-12T10:00:10Z", tool: "ler_correio", outcome: "handoff", handoff_id: "h1" },
    { at: "2026-12-12T10:01:05Z", tool: "criar_tarefa", outcome: "confirm", confirm_ref: 7 },
    { at: "2026-12-12T10:01:10Z", tool: "criar_tarefa", outcome: "result", confirm_ref: 7 },
    {
      at: "2026-12-12T10:01:30Z",
      tool: "decidir_aprovacao",
      outcome: "refused",
      code: "not_affirmed",
    },
  ],
  confirms: [
    {
      id: 7,
      tool: "criar_tarefa",
      readback: "Crio a tarefa «Ligar à Clara» no torrelume. Confirmas?",
      createdAt: "2026-12-12T10:01:05Z",
      usedAt: "2026-12-12T10:01:10Z",
      outcome: "ok",
      heard: true,
      affirmed: true,
      uiConfirmed: false,
      tapRequired: false,
      userTurn: "sim",
    },
  ],
  handoffs: [
    {
      id: "h1",
      kind: "ler_correio",
      request: "Lê o correio da Clara (filtros em JSON).",
      status: "done",
      confirmRef: null,
      resultMd: MARKER,
      error: null,
      startedAt: "2026-12-12T10:00:10Z",
      finishedAt: "2026-12-12T10:00:35Z",
      deliveredVia: "call",
      prompt: null,
    },
  ],
};

beforeEach(() => vi.clearAllMocks());

describe("CallsList", () => {
  it("shows each call: Lisbon start, length, end reason, cost, tools used and the summary's start", () => {
    render(<CallsList calls={[ITEM]} />);
    const row = screen.getByTestId("call-row");
    expect(row).toHaveAttribute("href", `/atlas/chamadas/${CALL}`);
    expect(within(row).getByTestId("call-started")).toHaveTextContent("12 dez 2026, 10:00");
    expect(within(row).getByTestId("call-length")).toHaveTextContent("2 min 2 s");
    expect(within(row).getByTestId("call-end-reason")).toHaveTextContent("Desligada");
    expect(within(row).getByTestId("call-cost")).toHaveTextContent("0,02 €");
    expect(within(row).getByTestId("call-tools")).toHaveTextContent("3 ferramentas");
    expect(within(row).getByTestId("call-excerpt")).toHaveTextContent(
      "Criada a tarefa Ligar à Clara.",
    );
  });

  it("marks an open call in orange with no cost, and an estimated cost as such", () => {
    render(
      <CallsList
        calls={[
          {
            ...ITEM,
            id: "open",
            endedAt: null,
            seconds: null,
            endReason: null,
            costEur: null,
            excerpt: null,
          },
          {
            ...ITEM,
            id: "swept",
            endReason: "swept",
            costEstimated: true,
            costEur: 0.9,
            toolCount: 1,
          },
        ]}
        truncated
      />,
    );
    const [open, swept] = screen.getAllByTestId("call-row");
    expect(within(open!).getByTestId("call-open")).toHaveAttribute("data-tone", "orange");
    expect(within(open!).getByTestId("call-cost")).toHaveTextContent("—");
    expect(within(open!).getByTestId("call-excerpt")).toHaveTextContent(
      "A chamada ainda está a decorrer.",
    );
    expect(within(swept!).getByTestId("call-cost")).toHaveTextContent("0,90 € (estimado)");
    expect(within(swept!).getByTestId("call-tools")).toHaveTextContent("1 ferramenta");
    expect(screen.getByTestId("calls-truncated")).toBeInTheDocument();
  });

  it("has an empty state", () => {
    render(<CallsList calls={[]} />);
    expect(screen.getByText("Ainda não há chamadas.")).toBeInTheDocument();
    expect(screen.queryByTestId("calls-list")).toBeNull();
  });
});

describe("CallDetail", () => {
  it("renders the summary, the numbers, the usage and the limits at the time", () => {
    render(<CallDetail call={DETAIL} deleteAction={vi.fn()} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Chamada de 12 dez 2026, 10:00",
    );
    expect(screen.getByTestId("call-summary")).toHaveTextContent("Criada a tarefa Ligar à Clara.");
    expect(screen.getByTestId("call-cost")).toHaveTextContent("0,02 €");
    expect(screen.getByTestId("call-tokens")).toHaveTextContent(/12\s345 entrada · 678 saída/);
    const limits = screen.getByTestId("call-limits");
    expect(limits).toHaveTextContent("30 min");
    expect(limits).toHaveTextContent("120 min");
    expect(limits).toHaveTextContent("30,00 €");
    expect(limits).toHaveTextContent("90 min");
    expect(limits).toHaveTextContent("28,50 €");
  });

  it("shows the transcript in order, a mail turn as exactly the stored marker and nothing else", () => {
    render(<CallDetail call={DETAIL} deleteAction={vi.fn()} />);
    const turns = screen.getAllByTestId("call-turn");
    expect(turns.map((t) => t.dataset.role)).toEqual(["user", "atlas", "user", "atlas"]);
    const redacted = turns[1]!;
    expect(redacted).toHaveAttribute("data-redacted", "1");
    expect(within(redacted).getByTestId("call-turn-text").textContent).toBe(MARKER);
    expect(within(turns[0]!).getByText("Alex")).toBeInTheDocument();
    // The hand-off's result is the same marker, as stored.
    expect(screen.getByTestId("call-handoff-result").textContent).toBe(MARKER);
  });

  it("lists the tools with their outcome, the read-back and how it was decided, and the hand-off", () => {
    render(<CallDetail call={DETAIL} deleteAction={vi.fn()} />);
    const tools = screen.getAllByTestId("call-tool");
    expect(tools).toHaveLength(4);
    expect(tools[0]).toHaveTextContent("ler_correio");
    expect(tools[0]).toHaveTextContent("pedido ao Atlas");
    expect(tools[2]).toHaveTextContent("feito · confirmação n.º 7");
    expect(tools[3]).toHaveTextContent("recusado (not_affirmed)");

    const confirm = screen.getByTestId("call-confirm");
    expect(within(confirm).getByTestId("call-confirm-readback")).toHaveTextContent(
      "Crio a tarefa «Ligar à Clara» no torrelume. Confirmas?",
    );
    expect(within(confirm).getByTestId("call-confirm-outcome")).toHaveTextContent("Confirmado");
    expect(confirm).toHaveTextContent("Resposta do Alex: «sim»");
    expect(confirm).toHaveTextContent("decidido por voz");

    const handoff = screen.getByTestId("call-handoff");
    expect(handoff).toHaveTextContent("Ler correio");
    expect(within(handoff).getByTestId("call-handoff-status")).toHaveTextContent("Feito");
    expect(handoff).toHaveTextContent("entregue na chamada");
  });

  it("an open call has no summary yet and cannot be deleted", () => {
    render(
      <CallDetail
        call={{
          ...DETAIL,
          endedAt: null,
          endReason: null,
          seconds: null,
          costEur: null,
          summaryMd: null,
        }}
        deleteAction={vi.fn()}
      />,
    );
    expect(screen.getByTestId("call-summary")).toHaveTextContent(
      "O resumo chega quando a chamada terminar.",
    );
    expect(screen.getByTestId("call-delete-open")).toBeDisabled();
  });
});

describe("DeleteCall", () => {
  it("asks first, says the cost stays in the ledger, deletes and goes back to the list", async () => {
    const user = userEvent.setup();
    const remove = vi.fn().mockResolvedValue({ ok: true });
    render(<DeleteCall callId={CALL} endedAt="2026-12-12T10:02:02Z" remove={remove} />);

    await user.click(screen.getByTestId("call-delete-open"));
    const dialog = screen.getByTestId("call-delete-dialog");
    expect(dialog).toHaveTextContent("Apagar esta chamada?");
    expect(dialog).toHaveTextContent("o custo fica no registo de gastos");
    expect(remove).not.toHaveBeenCalled();

    await user.click(screen.getByTestId("call-delete-confirm"));
    expect(remove).toHaveBeenCalledWith(CALL);
    expect(replace).toHaveBeenCalledWith("/atlas/chamadas");
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByTestId("call-delete-dialog")).toBeNull();
  });

  it("cancel closes the dialog without deleting", async () => {
    const user = userEvent.setup();
    const remove = vi.fn();
    render(<DeleteCall callId={CALL} endedAt="2026-12-12T10:02:02Z" remove={remove} />);
    await user.click(screen.getByTestId("call-delete-open"));
    await user.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByTestId("call-delete-dialog")).toBeNull();
    expect(remove).not.toHaveBeenCalled();
  });

  it("shows the server's refusal in pt-PT and stays on the call", async () => {
    const user = userEvent.setup();
    const remove = vi.fn().mockResolvedValue({
      ok: false,
      error: {
        code: "call_open",
        message:
          "Esta chamada ainda está aberta. Desliga-a primeiro; só se apaga uma chamada terminada.",
      },
    });
    render(<DeleteCall callId={CALL} endedAt="2026-12-12T10:02:02Z" remove={remove} />);
    await user.click(screen.getByTestId("call-delete-open"));
    await user.click(screen.getByTestId("call-delete-confirm"));
    expect(await screen.findByTestId("call-delete-error")).toHaveTextContent(
      "Esta chamada ainda está aberta.",
    );
    expect(screen.getByTestId("call-delete-dialog")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("a rejected action (no connection) is a message, not a crash", async () => {
    const user = userEvent.setup();
    const remove = vi.fn().mockRejectedValue(new Error("network"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<DeleteCall callId={CALL} endedAt="2026-12-12T10:02:02Z" remove={remove} />);
    await user.click(screen.getByTestId("call-delete-open"));
    await user.click(screen.getByTestId("call-delete-confirm"));
    expect(await screen.findByTestId("call-delete-error")).toHaveTextContent(
      "Sem ligação ao servidor.",
    );
  });
});
