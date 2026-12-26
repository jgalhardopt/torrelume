/**
 * The mandate levers: what each status offers, pause with a reason, resume (the owner only),
 * revoke behind a danger confirm, extend capped by the database rule, and a new key shown once.
 * Resuming over a cap warns with the numbers first and offers "Editar
 * orçamento"; the editor checks, sends and says what the gateway did.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  FIXTURE_AGENTS,
  FIXTURE_MANDATES,
  FIXTURE_NOW,
  FIXTURE_PRICED,
  FIXTURE_PROJECTS,
  FIXTURE_TEMPLATES,
} from "./fixtures";
import {
  eurCap,
  eurSpent,
  extendOptions,
  MandatesPanel,
  overCaps,
  overCapText,
  parseEurField,
  parseTokensField,
} from "./MandatesPanel";
import type { MandateView } from "./types";

const KEY = "gsk_0123456789abcdef0123456789abcdef";
const VK = {
  id: "aa5e3b67-0000-4000-8000-000000000001",
  value: "sk-bf-00000000-0000-4000-8000-00000000c0de",
};
const NOW = new Date(FIXTURE_NOW);

function setup(
  mandates: readonly MandateView[] = FIXTURE_MANDATES,
  failed = false,
  agentsFailed = false,
) {
  const actions = {
    createMandate: vi.fn(),
    mintKey: vi.fn(async (mandateId: string) => ({
      ok: true as const,
      minted: {
        mandateId,
        key: KEY,
        prefix: "gsk_0123",
        name: "mandate:builder-1:builder",
        expiresAt: "2026-12-06T19:30:00.000Z",
      },
      revoked: 1,
    })),
    pause: vi.fn(async () => ({
      ok: true as const,
      changed: true,
      gateway: { state: "ok" as const, disabled: 1, deleted: 0 },
    })),
    resume: vi.fn(async () => ({
      ok: true as const,
      changed: true,
      gateway: "not_configured" as const,
    })),
    revoke: vi.fn(async () => ({ ok: true as const, changed: true, gateway: null })),
    extend: vi.fn(async (_id: string, expiresAt: string) => ({
      ok: true as const,
      expiresAt,
      gateway: "not_needed" as const,
    })),
    setBudget: vi.fn(
      async (
        _id: string,
        budget: { eurPerDay: number | null; eurPerMonth: number | null; tokensPerMinute: number },
      ) => ({
        ok: true as const,
        changed: true,
        status: "paused" as "active" | "paused",
        budget: {
          eurPerDay: budget.eurPerDay,
          eurPerMonth: budget.eurPerMonth,
          tokensPerMinute: budget.tokensPerMinute,
        },
        gateway: "done" as "done" | "not_needed" | "not_configured" | "failed",
      }),
    ),
  };
  const onChanged = vi.fn();
  render(
    <MandatesPanel
      mandates={mandates}
      templates={FIXTURE_TEMPLATES}
      agents={FIXTURE_AGENTS}
      projects={FIXTURE_PROJECTS}
      pricedModels={FIXTURE_PRICED}
      now={NOW}
      actions={actions as never}
      onChanged={onChanged}
      failed={failed}
      agentsFailed={agentsFailed}
    />,
  );
  return { actions, onChanged };
}

const row = (agent: string) =>
  screen.getAllByTestId("mandate-row").find((el) => el.textContent?.includes(agent)) as HTMLElement;

afterEach(() => vi.restoreAllMocks());

describe("MandatesPanel", () => {
  it("lists live mandates with status, budget used and keys by prefix; ended ones folded", () => {
    setup();
    expect(screen.getByRole("heading", { name: "Mandatos (4)" })).toBeInTheDocument();
    const builder = row("Builder (opencode)");
    expect(within(builder).getByTestId("mandate-status")).toHaveTextContent("ativo");
    expect(builder).toHaveTextContent("gsk_Ab3d…");
    expect(within(builder).getByTestId("mandate-budget")).toHaveTextContent("1,84 €");
    expect(within(builder).getAllByRole("meter")).toHaveLength(2);
    expect(screen.getByText("Terminados (1)")).toBeInTheDocument();
  });

  it("an active mandate offers Pausar/Prolongar/Nova chave/Revogar; a paused one Retomar, never Pausar", () => {
    setup();
    const active = within(row("Builder (opencode)"));
    expect(active.getByRole("button", { name: "Pausar" })).toBeInTheDocument();
    expect(active.getByRole("button", { name: "Nova chave" })).toBeInTheDocument();
    expect(active.queryByRole("button", { name: "Retomar" })).not.toBeInTheDocument();
    const paused = within(row("Revisor"));
    expect(paused.getByRole("button", { name: "Retomar" })).toBeInTheDocument();
    expect(paused.queryByRole("button", { name: "Pausar" })).not.toBeInTheDocument();
    expect(row("Revisor")).toHaveTextContent("pausado: sentinela: 100 % do orçamento diário");
    expect(row("Mac do Alex")).toHaveTextContent("pausado: botão Parar tudo");
  });

  it("pauses with Alex's reason", async () => {
    const user = userEvent.setup();
    const { actions, onChanged } = setup();
    await user.click(within(row("Builder (opencode)")).getByRole("button", { name: "Pausar" }));
    const reason = screen.getByLabelText("Motivo");
    await user.clear(reason);
    await user.type(reason, "a rever o diff");
    await user.click(screen.getByTestId("pause-confirm"));
    expect(actions.pause).toHaveBeenCalledWith(FIXTURE_MANDATES[0]!.id, "a rever o diff");
    expect(await screen.findByRole("status")).toHaveTextContent("Mandato de builder-1 pausado");
    expect(onChanged).toHaveBeenCalled();
  });

  it("resumes a paused mandate under its caps in one click and says what the gateway did", async () => {
    const user = userEvent.setup();
    const { actions } = setup();
    await user.click(within(row("Mac do Alex")).getByTestId("mandate-resume"));
    expect(screen.queryByTestId("resume-dialog")).toBeNull();
    expect(actions.resume).toHaveBeenCalledWith(FIXTURE_MANDATES[2]!.id);
    expect(await screen.findByRole("status")).toHaveTextContent("gateway ainda não instalado");
  });

  it("revoking needs a reason and the danger confirm", async () => {
    const user = userEvent.setup();
    const { actions } = setup();
    await user.click(within(row("Verificador web")).getByRole("button", { name: "Revogar" }));
    const confirm = screen.getByTestId("revoke-confirm");
    expect(confirm).toBeDisabled();
    expect(confirm.className).toContain("text-danger");
    await user.type(screen.getByLabelText("Motivo"), "loop terminado");
    await user.click(confirm);
    expect(actions.revoke).toHaveBeenCalledWith(FIXTURE_MANDATES[3]!.id, "loop terminado");
  });

  it("a new key is shown once and gone when its dialog closes, never logged", async () => {
    const spies = (["log", "info", "warn", "error"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {}),
    );
    const user = userEvent.setup();
    setup();
    await user.click(within(row("Builder (opencode)")).getByTestId("mandate-mint"));
    await user.click(screen.getByTestId("mint-confirm"));
    expect(await screen.findByText(KEY)).toBeInTheDocument();
    await user.click(screen.getByTestId("key-once-done"));
    expect(document.body.textContent).not.toContain(KEY);
    for (const spy of spies)
      for (const args of spy.mock.calls) expect(JSON.stringify(args)).not.toContain(KEY);
  });

  it("Nova chave asks first: the previous keys of this mandate stop working (by prefix)", async () => {
    const user = userEvent.setup();
    const { actions } = setup();
    await user.click(within(row("Builder (opencode)")).getByTestId("mandate-mint"));
    const dialog = screen.getByTestId("mint-confirm-dialog");
    expect(dialog).toHaveTextContent("As chaves anteriores deste mandato deixam de funcionar");
    expect(screen.getByTestId("mint-confirm-text")).toHaveTextContent("(gsk_Ab3d…)");
    expect(actions.mintKey).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByTestId("mint-confirm-dialog")).toBeNull();
    expect(actions.mintKey).not.toHaveBeenCalled();
  });

  it("confirmed, Nova chave rotates once and says how many old keys were revoked", async () => {
    const user = userEvent.setup();
    const { actions, onChanged } = setup();
    await user.click(within(row("Builder (opencode)")).getByTestId("mandate-mint"));
    await user.click(screen.getByTestId("mint-confirm"));
    expect(actions.mintKey).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("mint-dialog")).toHaveTextContent(KEY);
    expect(screen.getByRole("status")).toHaveTextContent("1 chave anterior revogada");
    expect(onChanged).toHaveBeenCalled();
  });

  it("a refused rotation stays in the confirm step with the reason; no key is shown", async () => {
    const user = userEvent.setup();
    const { actions } = setup();
    actions.mintKey.mockImplementationOnce(
      async () =>
        ({
          ok: false as const,
          error: {
            code: "validation_failed",
            message: "Só um mandato ativo e dentro da validade recebe chaves.",
          },
        }) as never,
    );
    await user.click(within(row("Builder (opencode)")).getByTestId("mandate-mint"));
    await user.click(screen.getByTestId("mint-confirm"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Só um mandato ativo");
    expect(screen.getByTestId("mint-confirm-dialog")).toBeInTheDocument();
    expect(screen.queryByTestId("mint-dialog")).toBeNull();
  });

  it("extend offers +30, +90 and the maximum, never past 366 days after creation", async () => {
    const options = extendOptions(
      { createdAt: "2026-01-01T00:00:00.000Z", expiresAt: "2026-12-20T00:00:00.000Z" },
      NOW,
    );
    const max = Date.parse("2026-01-01T00:00:00.000Z") + 366 * 86_400_000;
    expect(options.map((o) => o.at <= max)).toEqual([true, true, true]);
    expect(options[1]?.at).toBe(max); // +90 d would pass the rule: capped
    const user = userEvent.setup();
    const { actions } = setup();
    await user.click(within(row("Verificador web")).getByRole("button", { name: "Prolongar" }));
    await user.click(
      within(screen.getByTestId("extend-dialog")).getByRole("button", { name: /\+30 dias/ }),
    );
    const [, iso] = actions.extend.mock.calls[0] ?? [];
    expect(Date.parse(String(iso))).toBe(
      Date.parse(FIXTURE_MANDATES[3]!.expiresAt) + 30 * 86_400_000,
    );
  });

  it("Nova chave that repaired the gateway key shows both keys once; both gone on close", async () => {
    const user = userEvent.setup();
    const { actions } = setup();
    actions.mintKey.mockImplementationOnce(
      async (mandateId: string) =>
        ({
          ok: true as const,
          minted: {
            mandateId,
            key: KEY,
            prefix: "gsk_0123",
            name: "mandate:builder-1:builder",
            expiresAt: "2026-12-06T19:30:00.000Z",
          },
          revoked: 1,
          gateway: "done" as const,
          gatewayKey: VK,
        }) as never,
    );
    await user.click(within(row("Builder (opencode)")).getByTestId("mandate-mint"));
    await user.click(screen.getByTestId("mint-confirm"));
    expect(await screen.findByTestId("gateway-key-once")).toHaveTextContent(VK.value);
    expect(screen.getByText(KEY)).toBeInTheDocument();
    await user.click(screen.getByTestId("key-once-done"));
    expect(document.body.textContent).not.toContain(VK.value);
    expect(document.body.textContent).not.toContain(KEY);
  });

  it("a resume that repaired the gateway key shows it once in its own dialog", async () => {
    const user = userEvent.setup();
    const { actions } = setup();
    actions.resume.mockImplementationOnce(
      async () =>
        ({
          ok: true as const,
          changed: true,
          gateway: "done" as const,
          gatewayKey: VK,
        }) as never,
    );
    await user.click(within(row("Revisor")).getByTestId("mandate-resume"));
    // The reviewer is at its day cap: the warning first, then "Retomar mesmo assim".
    await user.click(screen.getByTestId("resume-anyway"));
    const dialog = await screen.findByTestId("gateway-key-dialog");
    expect(dialog).toHaveTextContent(VK.value);
    expect(screen.getByRole("status")).toHaveTextContent("retomado");
    await user.click(within(dialog).getByTestId("key-once-done"));
    expect(document.body.textContent).not.toContain(VK.value);
  });

  /* ------------------------------------------------------------------------ */
  /* over the cap, and "Editar orçamento"                                     */
  /* ------------------------------------------------------------------------ */

  const REVIEWER = FIXTURE_MANDATES[1]!; // paused by the sentinel at 3 € of 3 € today
  const withSpend = (todayEur: number, monthEur: number, over: Partial<MandateView> = {}) => [
    { ...REVIEWER, spend: { todayEur, monthEur }, ...over },
  ];

  it("resuming over the day cap warns with the numbers and resumes nothing yet", async () => {
    const user = userEvent.setup();
    const { actions } = setup(withSpend(1.05, 12.4, { eurPerDay: 1, eurPerRun: 0.5 }));
    await user.click(within(row("Revisor")).getByTestId("mandate-resume"));
    const dialog = screen.getByTestId("resume-dialog");
    expect(within(dialog).getByTestId("resume-over-cap")).toHaveTextContent(
      "Gasto hoje (UTC) 1,0500 € de 1,00 €: retomar agora volta a pausar dentro de um minuto. Editar o orçamento primeiro?",
    );
    expect(within(dialog).getByRole("button", { name: "Editar orçamento" })).toBeInTheDocument();
    expect(actions.resume).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByTestId("resume-dialog")).toBeNull();
    expect(actions.resume).not.toHaveBeenCalled();
  });

  it("names the month cap too, and a sub-cent cap with 4 decimals", async () => {
    const user = userEvent.setup();
    setup(withSpend(0.0023, 30.5, { eurPerDay: 0.002 }));
    await user.click(within(row("Revisor")).getByTestId("mandate-resume"));
    expect(screen.getByTestId("resume-over-cap")).toHaveTextContent(
      "Gasto hoje (UTC) 0,0023 € de 0,0020 €; gasto este mês (UTC) 30,5000 € de 30,00 €: retomar agora volta a pausar",
    );
  });

  it("under both caps there is no warning: one click resumes", async () => {
    const user = userEvent.setup();
    const { actions } = setup(withSpend(2.9999, 29.99));
    await user.click(within(row("Revisor")).getByTestId("mandate-resume"));
    expect(screen.queryByTestId("resume-dialog")).toBeNull();
    expect(screen.queryByTestId("resume-over-cap")).toBeNull();
    expect(actions.resume).toHaveBeenCalledWith(REVIEWER.id);
  });

  it("over the cap, Retomar mesmo assim still resumes (Alex decides)", async () => {
    const user = userEvent.setup();
    const { actions } = setup();
    await user.click(within(row("Revisor")).getByTestId("mandate-resume"));
    await user.click(screen.getByTestId("resume-anyway"));
    expect(actions.resume).toHaveBeenCalledWith(REVIEWER.id);
    expect(await screen.findByRole("status")).toHaveTextContent("retomado");
  });

  it("the warning opens the budget editor, which submits and never resumes", async () => {
    const user = userEvent.setup();
    const { actions, onChanged } = setup();
    await user.click(within(row("Revisor")).getByTestId("mandate-resume"));
    await user.click(screen.getByTestId("resume-edit-budget"));
    const editor = screen.getByTestId("budget-dialog");
    expect(screen.queryByTestId("resume-dialog")).toBeNull();
    expect(within(editor).getByTestId("budget-spend")).toHaveTextContent(
      "Gasto hoje (UTC) 3,0000 €, este mês (UTC) 12,4000 €",
    );
    const day = within(editor).getByLabelText("€ por dia (UTC)");
    expect(day).toHaveValue("3");
    expect(within(editor).getByLabelText("€ por mês")).toHaveValue("30");
    await user.clear(day);
    await user.type(day, "4,5");
    await user.type(within(editor).getByLabelText("tokens/min"), "150 000");
    await user.type(within(editor).getByLabelText("Nota (opcional)"), "revisão longa");
    await user.click(within(editor).getByTestId("budget-save"));
    expect(actions.setBudget).toHaveBeenCalledWith(REVIEWER.id, {
      eurPerDay: 4.5,
      eurPerMonth: 30,
      tokensPerMinute: 150_000,
      note: "revisão longa",
    });
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent(
      "Orçamento de reviewer-sonnet: 4,50 € por dia (UTC), 30,00 € por mês, 150 000 tokens/min; chave do gateway atualizada.",
    );
    expect(status).toHaveTextContent("O mandato continua pausado");
    expect(screen.queryByTestId("budget-dialog")).toBeNull();
    expect(actions.resume).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalled();
  });

  it("Editar orçamento is on every live api mandate's row, never on a subscription one", () => {
    setup();
    expect(
      within(row("Builder (opencode)")).getByTestId("mandate-budget-edit"),
    ).toBeInTheDocument();
    expect(within(row("Revisor")).getByTestId("mandate-budget-edit")).toBeInTheDocument();
    expect(within(row("Mac do Alex")).queryByTestId("mandate-budget-edit")).toBeNull();
  });

  it("the editor checks the figures before sending anything", async () => {
    const user = userEvent.setup();
    const { actions } = setup();
    await user.click(within(row("Builder (opencode)")).getByTestId("mandate-budget-edit"));
    const editor = screen.getByTestId("budget-dialog");
    const day = within(editor).getByLabelText("€ por dia (UTC)");
    const tokens = within(editor).getByLabelText("tokens/min");
    const save = within(editor).getByTestId("budget-save");
    await user.type(tokens, "200000");
    await user.clear(day);
    await user.type(day, "80");
    await user.click(save);
    expect(within(editor).getByRole("alert")).toHaveTextContent(
      "O limite por dia não pode passar o limite por mês.",
    );
    await user.clear(day);
    await user.type(day, "1,23456");
    await user.click(save);
    expect(within(editor).getByRole("alert")).toHaveTextContent("no máximo 4 casas decimais");
    await user.clear(day);
    await user.type(day, "0,5");
    await user.click(save);
    expect(within(editor).getByRole("alert")).toHaveTextContent(
      "O limite por execução (1,00 €) não pode passar",
    );
    await user.clear(tokens);
    await user.clear(day);
    await user.type(day, "6");
    await user.click(save);
    expect(within(editor).getByRole("alert")).toHaveTextContent("Tokens por minuto");
    expect(actions.setBudget).not.toHaveBeenCalled();
    await user.type(tokens, "200000");
    await user.click(save);
    expect(actions.setBudget).toHaveBeenCalledWith(FIXTURE_MANDATES[0]!.id, {
      eurPerDay: 6,
      eurPerMonth: 50,
      tokensPerMinute: 200_000,
    });
  });

  it("a refusal stays in the editor; a gateway failure is said in the danger tone", async () => {
    const user = userEvent.setup();
    const { actions } = setup();
    actions.setBudget.mockImplementationOnce(
      async () =>
        ({
          ok: false as const,
          error: {
            code: "validation_failed",
            message: "O mandato expirou: prolonga a validade primeiro.",
          },
        }) as never,
    );
    await user.click(within(row("Builder (opencode)")).getByTestId("mandate-budget-edit"));
    const editor = screen.getByTestId("budget-dialog");
    await user.type(within(editor).getByLabelText("tokens/min"), "200000");
    await user.click(within(editor).getByTestId("budget-save"));
    expect(await within(editor).findByRole("alert")).toHaveTextContent("O mandato expirou");
    expect(screen.getByTestId("budget-dialog")).toBeInTheDocument();

    actions.setBudget.mockImplementationOnce(async () => ({
      ok: true as const,
      changed: true,
      status: "active" as const,
      budget: { eurPerDay: 5, eurPerMonth: 50, tokensPerMinute: 200_000 },
      gateway: "failed" as const,
    }));
    await user.click(within(editor).getByTestId("budget-save"));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("guardado, mas o gateway não respondeu");
    expect(alert.className).toContain("text-terracotta");
    expect(screen.queryByTestId("budget-dialog")).toBeNull();
  });
});

describe("over the cap: the numbers", () => {
  it("is at the cap or above it, per period, api only", () => {
    const base = FIXTURE_MANDATES[1]!;
    expect(overCaps(base)).toEqual([{ period: "day", spent: 3, cap: 3 }]);
    expect(overCaps({ ...base, spend: { todayEur: 2.99, monthEur: 12.4 } })).toEqual([]);
    expect(overCaps({ ...base, eurPerDay: null, spend: { todayEur: 99, monthEur: 30 } })).toEqual([
      { period: "month", spent: 30, cap: 30 },
    ]);
    expect(overCaps(FIXTURE_MANDATES[2]!)).toEqual([]); // subscription: no € cap
    expect(overCapText([{ period: "day", spent: 1.05, cap: 1 }])).toBe(
      "Gasto hoje (UTC) 1,0500\u00a0€ de 1,00\u00a0€: retomar agora volta a pausar dentro de um minuto. Editar o orçamento primeiro?",
    );
  });

  it("formats spend with 4 decimals and caps with 2 (4 under one cent)", () => {
    const plain = (text: string) => text.replace(/\s/g, " ");
    expect(plain(eurSpent(1.05))).toBe("1,0500 €");
    expect(plain(eurCap(1))).toBe("1,00 €");
    expect(plain(eurCap(0.002))).toBe("0,0020 €");
    expect(plain(eurCap(1.0005))).toBe("1,0005 €");
    expect(plain(eurCap(0))).toBe("0,00 €");
  });

  it("reads the editor's fields as Alex types them", () => {
    expect(parseEurField("")).toBeNull();
    expect(parseEurField(" 2,5 ")).toBe(2.5);
    expect(parseEurField("0.0025")).toBe(0.0025);
    expect(parseEurField("1,00005")).toBe("invalid");
    expect(parseEurField("-1")).toBe("invalid");
    expect(parseEurField("abc")).toBe("invalid");
    expect(parseTokensField("200 000")).toBe(200_000);
    expect(parseTokensField("200.000")).toBe(200_000);
    expect(parseTokensField("0")).toBe("invalid");
    expect(parseTokensField("")).toBe("invalid");
    expect(parseTokensField("1,5")).toBe("invalid");
  });

  // J (ADR-0022 D9) — a failed read is an error, never "Nenhum mandato vivo".
  it("says the mandates could not be read instead of claiming there are none", () => {
    setup([], true);
    expect(screen.getByTestId("mandates-error")).toHaveTextContent(
      "Não foi possível ler os mandatos.",
    );
    expect(screen.queryByTestId("mandates-empty")).not.toBeInTheDocument();
  });

  // The failed state offers the retry, and claims nothing about a list it does not draw.
  it("offers 'Tentar de novo' on a failed read, with no count and no 'pode não ser tudo'", () => {
    setup([], true);
    const error = screen.getByTestId("mandates-error");
    const retry = within(error).getByRole("link", { name: "Tentar de novo" });
    expect(retry).toHaveAttribute("href", "/sentinela");
    expect(error).not.toHaveTextContent(/pode não ser tudo/);
    expect(screen.getByTestId("mandates-panel")).not.toHaveTextContent(/pode não ser tudo/);
    expect(screen.getByRole("heading", { name: "Mandatos" })).toBeInTheDocument();
    expect(screen.queryByTestId("mandate-row")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mandates-agents-error")).not.toBeInTheDocument();
  });

  it("keeps the mandates that loaded when only the agents read failed, and says so", () => {
    setup(FIXTURE_MANDATES, false, true);
    expect(screen.queryByTestId("mandates-error")).not.toBeInTheDocument();
    expect(screen.getAllByTestId("mandate-row").length).toBeGreaterThan(0);
    expect(screen.getByRole("heading", { name: "Mandatos (4)" })).toBeInTheDocument();
    const notice = screen.getByTestId("mandates-agents-error");
    expect(notice).toHaveTextContent("Não foi possível ler os agentes");
    expect(within(notice).getByRole("link", { name: "Tentar de novo" })).toHaveAttribute(
      "href",
      "/sentinela",
    );
  });
});
