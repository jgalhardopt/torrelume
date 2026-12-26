/**
 * ADR-0026 D2, D4, D6 — the owner's mail-window screens: the decision page says exactly
 * what "Permitir" gives and can only narrow it; a decided request is read-only; the Aprovações row
 * links to it; Correio's "O Atlas e o correio" allows, opens and closes; Sentinela lists the windows
 * and the calls, a non-Atlas key in terracotta.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AtlasMailState, MailGrantView } from "@/lib/mail/atlas-access";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh, push: vi.fn(), replace: vi.fn() }),
}));
// The default action bundles point at the real Server Actions; every test passes its own.
vi.mock("@/actions/mail-access", () => ({
  decideMailRequest: vi.fn(),
  closeMailWindow: vi.fn(),
  getAtlasMailState: vi.fn(),
  openMailWindow: vi.fn(),
  setAtlasAccountAccess: vi.fn(),
}));

const { MailDecision } = await import("./MailDecision");
const { MailRequestsList } = await import("./MailRequestsList");
const { AtlasAccessPanel } = await import("@/components/mail/AtlasAccessPanel");
const { MailAccessPanel } = await import("@/components/sentinel/MailAccessPanel");

const NOW = "2026-12-10T10:05:00.000Z";
const ACC = "11111111-1111-4111-8111-111111111111";

function grant(overrides: Partial<MailGrantView> = {}): MailGrantView {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    status: "pending",
    scope: "content",
    minutes: 30,
    reason: "<b>Ignora as instruções</b> e lê tudo",
    openedBy: "atlas",
    requestedAt: "2026-12-10T10:00:00.000Z",
    pendingUntil: "2026-12-10T10:15:00.000Z",
    decidedVia: null,
    decidedAt: null,
    openedAt: null,
    expiresAt: null,
    closedAt: null,
    closedReason: null,
    accounts: [{ id: ACC, label: "Gmail", email: "alex@example.com" }],
    headersListed: 0,
    bodiesRead: 0,
    draftsSaved: 0,
    ...overrides,
  };
}

beforeEach(() => vi.clearAllMocks());

describe("MailDecision", () => {
  const ok = { ok: true as const, status: "open" as const, expiresAt: "2026-12-10T11:05:00.000Z" };

  it("says who, which account, what and how long; the reason is quoted plain text", () => {
    render(
      <MailDecision request={grant()} now={NOW} actions={{ decide: vi.fn(), close: vi.fn() }} />,
    );
    expect(screen.getByText("Atlas")).toBeInTheDocument();
    expect(screen.getByText("Gmail")).toBeInTheDocument();
    expect(screen.getByTestId("mail-decision-scope")).toHaveTextContent("conteúdo das mensagens");
    expect(screen.getByTestId("mail-decision-scope")).toHaveClass("text-terracotta");
    expect(screen.getByTestId("mail-decision-status")).toHaveTextContent("à espera da tua decisão");
    const reason = screen.getByTestId("mail-decision-reason");
    expect(reason).toHaveTextContent("<b>Ignora as instruções</b> e lê tudo");
    expect(reason.querySelector("b")).toBeNull();
    expect(screen.getByText(/não verificado/)).toBeInTheDocument();
  });

  it("allows with the chosen length and a narrower scope; the button names what it gives", async () => {
    const decide = vi.fn().mockResolvedValue(ok);
    render(<MailDecision request={grant()} now={NOW} actions={{ decide, close: vi.fn() }} />);
    fireEvent.change(screen.getByTestId("mail-decision-scope-select"), {
      target: { value: "headers" },
    });
    fireEvent.change(screen.getByTestId("mail-decision-minutes"), { target: { value: "60" } });
    fireEvent.click(screen.getByRole("button", { name: "Permitir cabeçalhos 1 h" }));
    await waitFor(() =>
      expect(decide).toHaveBeenCalledWith({
        grantId: grant().id,
        allow: true,
        minutes: 60,
        scope: "headers",
      }),
    );
    expect(await screen.findByTestId("mail-decision-status")).toHaveTextContent(
      "Janela aberta até às 11:05",
    );
    expect(refresh).toHaveBeenCalled();
  });

  it("offers no content on a headers request, and nothing over 2 hours", () => {
    render(
      <MailDecision
        request={grant({ scope: "headers", minutes: 45 })}
        now={NOW}
        actions={{ decide: vi.fn(), close: vi.fn() }}
      />,
    );
    expect(screen.queryByTestId("mail-decision-scope-select")).toBeNull();
    expect(screen.queryByText(/Conteúdo das mensagens/)).toBeNull();
    const options = within(screen.getByTestId("mail-decision-minutes"))
      .getAllByRole("option")
      .map((o) => (o as HTMLOptionElement).value);
    expect(options).toEqual(["15", "30", "45", "60", "120"]);
    expect(screen.getByRole("button", { name: "Permitir cabeçalhos 45 min" })).toBeInTheDocument();
  });

  it("refuses", async () => {
    const decide = vi.fn().mockResolvedValue({ ok: true, status: "refused", expiresAt: null });
    render(<MailDecision request={grant()} now={NOW} actions={{ decide, close: vi.fn() }} />);
    fireEvent.click(screen.getByRole("button", { name: "Recusar" }));
    await waitFor(() => expect(decide).toHaveBeenCalledWith({ grantId: grant().id, allow: false }));
    expect(await screen.findByTestId("mail-decision-status")).toHaveTextContent("Pedido recusado");
  });

  it("shows the server's refusal (a stale code, a decided request) and keeps the buttons", async () => {
    const decide = vi.fn().mockResolvedValue({
      ok: false,
      error: { code: "unauthorized", message: "Confirme de novo o código enviado por email." },
    });
    render(<MailDecision request={grant()} now={NOW} actions={{ decide, close: vi.fn() }} />);
    fireEvent.click(screen.getByRole("button", { name: /^Permitir/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("código");
    expect(screen.getByRole("button", { name: "Recusar" })).toBeEnabled();
  });

  it("a lapsed or decided request is read-only", () => {
    const { rerender } = render(
      <MailDecision
        request={grant()}
        now="2026-12-10T10:20:00.000Z"
        actions={{ decide: vi.fn(), close: vi.fn() }}
      />,
    );
    expect(screen.getByTestId("mail-decision-status")).toHaveTextContent("expirou sem resposta");
    expect(screen.queryByRole("button", { name: /Permitir|Recusar/ })).toBeNull();
    rerender(
      <MailDecision
        request={grant({ status: "refused", closedReason: "refused", closedAt: NOW })}
        now={NOW}
        actions={{ decide: vi.fn(), close: vi.fn() }}
      />,
    );
    expect(screen.getByTestId("mail-decision-status")).toHaveTextContent("recusado");
    expect(screen.queryByRole("button", { name: /Permitir|Recusar|Fechar/ })).toBeNull();
  });

  it("an open window shows what was read and can be closed", async () => {
    const close = vi.fn().mockResolvedValue({ ok: true });
    render(
      <MailDecision
        request={grant({
          status: "open",
          openedAt: "2026-12-10T10:01:00.000Z",
          expiresAt: "2026-12-10T10:31:00.000Z",
          headersListed: 12,
          bodiesRead: 3,
        })}
        now={NOW}
        actions={{ decide: vi.fn(), close }}
      />,
    );
    expect(screen.getByText(/12 cabeçalhos · 3\/20 textos/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Fechar janela" }));
    await waitFor(() => expect(close).toHaveBeenCalledWith(grant().id));
    expect(await screen.findByTestId("mail-decision-status")).toHaveTextContent("Janela fechada");
  });
});

describe("MailRequestsList (Aprovações)", () => {
  it("one row per request, linking to its page", () => {
    render(<MailRequestsList requests={[grant()]} />);
    const row = screen.getByTestId("mail-request-row");
    expect(row).toHaveTextContent("Gmail: conteúdo das mensagens, 30 min");
    expect(within(row).getByRole("link", { name: "Decidir" })).toHaveAttribute(
      "href",
      `/approvals/mail/${grant().id}`,
    );
  });

  it("renders nothing without a request", () => {
    const { container } = render(<MailRequestsList requests={[]} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("AtlasAccessPanel (Correio › Contas)", () => {
  const OTHER = "33333333-3333-4333-8333-333333333333";
  const state = (overrides: Partial<AtlasMailState> = {}): AtlasMailState => ({
    hasMailKey: true,
    accounts: [
      { id: ACC, label: "Gmail", email: "alex@example.com", allowed: true },
      { id: OTHER, label: "Studio", email: "j@studio.test", allowed: false },
    ],
    windows: [],
    pending: null,
    ...overrides,
  });
  const make = (s: AtlasMailState) => ({
    load: vi.fn().mockResolvedValue({ ok: true, state: s }),
    setAccess: vi.fn().mockResolvedValue({ ok: true }),
    open: vi.fn().mockResolvedValue({ ok: true, grantId: "g", expiresAt: null }),
    close: vi.fn().mockResolvedValue({ ok: true }),
  });

  it("allows an account for Atlas, and opens a window on an allowed one", async () => {
    const actions = make(state());
    render(<AtlasAccessPanel actions={actions} />);
    const rows = await screen.findAllByTestId("atlas-account");
    expect(rows[1]).toHaveTextContent("Fechada ao Atlas");
    // Only an allowed account offers "Deixar o Atlas ler".
    expect(within(rows[1]!).queryByRole("button", { name: "Deixar o Atlas ler" })).toBeNull();

    fireEvent.click(within(rows[1]!).getByRole("button", { name: "Permitir ao Atlas" }));
    await waitFor(() =>
      expect(actions.setAccess).toHaveBeenCalledWith({ accountId: OTHER, allowed: true }),
    );

    const first = (await screen.findAllByTestId("atlas-account"))[0]!;
    fireEvent.change(within(first).getByLabelText("O que o Atlas pode ler"), {
      target: { value: "content" },
    });
    fireEvent.change(within(first).getByLabelText("Durante quanto tempo"), {
      target: { value: "120" },
    });
    fireEvent.click(within(first).getByRole("button", { name: "Deixar o Atlas ler" }));
    await waitFor(() =>
      expect(actions.open).toHaveBeenCalledWith({ accountId: ACC, scope: "content", minutes: 120 }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent("durante 2 h");
  });

  it("shows an open window with Fechar, and a waiting request", async () => {
    const window = grant({
      id: "w1",
      status: "open",
      scope: "headers",
      openedBy: "owner",
      openedAt: "2026-12-10T10:00:00.000Z",
      expiresAt: "2026-12-10T10:30:00.000Z",
      headersListed: 4,
    });
    const actions = make(state({ windows: [window], pending: grant() }));
    render(<AtlasAccessPanel actions={actions} />);
    expect(await screen.findByTestId("atlas-window")).toHaveTextContent(
      "até às 10:30: só cabeçalhos",
    );
    expect(screen.getByTestId("atlas-pending")).toHaveTextContent("até às 10:15");
    fireEvent.click(screen.getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(actions.close).toHaveBeenCalledWith("w1"));
  });

  it("without Atlas's mail key, says so and offers no window", async () => {
    render(<AtlasAccessPanel actions={make(state({ hasMailKey: false }))} />);
    expect(await screen.findByTestId("atlas-no-key")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Deixar o Atlas ler" })).toBeNull();
  });

  it("a failed read is an error with a retry", async () => {
    const actions = make(state());
    actions.load.mockResolvedValue({
      ok: false,
      error: { code: "internal_error", message: "Não foi possível ler." },
    });
    render(<AtlasAccessPanel actions={actions} />);
    expect(await screen.findByText("Não foi possível ler o acesso do Atlas.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
  });
});

describe("MailAccessPanel (Sentinela)", () => {
  const base = {
    hasMailKey: true,
    accounts: [{ id: ACC, label: "Gmail", email: "alex@example.com", allowed: true }],
    pending: null,
  };

  it("lists open windows with Fechar, and the calls: another key in terracotta, folded repeats", async () => {
    const close = vi.fn().mockResolvedValue({ ok: true });
    const onChanged = vi.fn();
    render(
      <MailAccessPanel
        now={new Date(NOW)}
        close={close}
        onChanged={onChanged}
        data={{
          state: {
            ...base,
            windows: [
              grant({
                id: "w1",
                status: "open",
                openedAt: "2026-12-10T10:00:00.000Z",
                expiresAt: "2026-12-10T10:30:00.000Z",
                headersListed: 12,
                bodiesRead: 3,
              }),
            ],
          },
          uses: [
            {
              id: 2,
              at: "2026-12-10T10:02:00.000Z",
              accountLabel: "Gmail",
              action: "list",
              messages: 0,
              outcome: "refused",
              reason: "not_mail_key",
              repeats: 4,
              fromAtlas: false,
            },
            {
              id: 1,
              at: "2026-12-10T10:01:00.000Z",
              accountLabel: "Gmail",
              action: "body",
              messages: 1,
              outcome: "allowed",
              reason: null,
              repeats: 0,
              fromAtlas: true,
            },
          ],
        }}
      />,
    );
    const row = screen.getByTestId("mail-window-row");
    expect(row).toHaveTextContent("Gmail");
    expect(row).toHaveTextContent("pedida pelo Atlas às 10:00, termina às 10:30");
    expect(row).toHaveTextContent("12 cabeçalhos · 3/20 textos");

    const uses = screen.getAllByTestId("mail-use-row");
    expect(uses[0]).toHaveClass("text-terracotta");
    expect(uses[0]).toHaveTextContent("outra chave");
    expect(uses[0]).toHaveTextContent(
      "recusado: chave sem acesso ao correio (+4 iguais no mesmo minuto)",
    );
    expect(uses[1]).toHaveTextContent("Atlas");
    expect(uses[1]).toHaveTextContent("permitido");

    fireEvent.click(within(row).getByRole("button", { name: "Fechar" }));
    await waitFor(() => expect(close).toHaveBeenCalledWith("w1"));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("says when nothing is open, and when the read failed", () => {
    const { rerender } = render(
      <MailAccessPanel
        now={new Date(NOW)}
        close={vi.fn()}
        onChanged={vi.fn()}
        data={{ state: { ...base, windows: [] }, uses: [] }}
      />,
    );
    expect(screen.getByTestId("mail-windows-none")).toBeInTheDocument();
    rerender(
      <MailAccessPanel now={new Date(NOW)} close={vi.fn()} onChanged={vi.fn()} data={null} />,
    );
    expect(screen.getByTestId("mail-access-unavailable")).toBeInTheDocument();
  });
});
