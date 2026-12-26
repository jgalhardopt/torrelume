import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const updateLlmTriageSettings = vi.fn();
const testLlmModel = vi.fn();

vi.mock("@/actions/llm-settings", () => ({ updateLlmTriageSettings, testLlmModel }));

const { ModelsPanel } = await import("./ModelsPanel");

/** A half-configured install: DeepSeek and OpenRouter keyed, the rest not. */
const CONFIGURED = { deepseek: true, openrouter: true, gemini: false, qwen: false } as const;

const SETTINGS = {
  primary: { provider: "deepseek" as const, model: "deepseek-flash" },
  fallback: { provider: "openrouter" as const, model: "google/gemini-3.5-flash-lite" },
};

function renderPanel() {
  return render(
    <ModelsPanel
      settings={SETTINGS}
      providersConfigured={CONFIGURED}
      lastDecision={{ provider: "deepseek", model: "deepseek-flash", at: "2026-09-16T10:00:00Z" }}
    />,
  );
}

/** `getAllBy*`[n] under `noUncheckedIndexedAccess` — fail loudly instead of asserting non-null. */
function at<T>(items: readonly T[], index: number, what: string): T {
  const item = items[index];
  if (item === undefined) throw new Error(`${what}: nothing at index ${index}`);
  return item;
}

const providerSelect = (index: number) =>
  at(screen.getAllByLabelText("Fornecedor"), index, "provider");
const modelSelect = (index: number) => at(screen.getAllByLabelText("Modelo"), index, "modelo");
const testButton = (index: number) =>
  at(screen.getAllByRole("button", { name: "Testar" }), index, "testar");

beforeEach(() => {
  vi.clearAllMocks();
});

describe("ModelsPanel", () => {
  it("renders the catalog for the stored chain, with prices and the last decision", () => {
    renderPanel();

    expect(providerSelect(0)).toHaveValue("deepseek");
    expect(modelSelect(0)).toHaveValue("deepseek-flash");
    expect(providerSelect(1)).toHaveValue("openrouter");
    expect(modelSelect(1)).toHaveValue("google/gemini-3.5-flash-lite");

    expect(
      within(modelSelect(0)).getByRole("option", { name: /DeepSeek V4 Pro/ }),
    ).toHaveTextContent("1,32 / 3,96 US$ por milhão");

    // 900 in + 120 out at 0,30 / 1,20 US$ per million = 0,000414 US$ a call: quoted per 1000
    // calls so the money keeps two decimals (ADR-0022 D10).
    expect(
      screen.getByText(/≈ 0,41 US\$ por 1000 chamadas \(900 de entrada, 120 de saída cada\)/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Última decisão:/)).toHaveTextContent(/DeepSeek.*deepseek-flash/);
    expect(screen.getByText(/profiles\/atlas\/config\.yaml/)).toBeInTheDocument();
  });

  it("lists a provider without a key but disables it, naming the variable", () => {
    renderPanel();

    const gemini = within(providerSelect(0)).getByRole("option", { name: /Google Gemini/ });
    expect(gemini).toBeDisabled();
    expect(gemini).toHaveTextContent("(sem chave: GEMINI_API_KEY)");
    expect(within(providerSelect(0)).getByRole("option", { name: /DeepSeek/ })).toBeEnabled();
  });

  it("reveals the free-text model id behind “outro…”", async () => {
    const user = userEvent.setup();
    renderPanel();

    expect(screen.queryByLabelText("Id do modelo")).not.toBeInTheDocument();

    await user.selectOptions(modelSelect(0), "__custom__");

    const custom = screen.getByLabelText("Id do modelo");
    expect(custom).toHaveAttribute("maxLength", "120");
    expect(
      at(screen.getAllByText("custo por chamada desconhecido"), 0, "custo"),
    ).toBeInTheDocument();
    // An empty free-text id is not a chain worth saving.
    expect(screen.getByRole("button", { name: "Guardar" })).toBeDisabled();

    await user.type(custom, "deepseek-reasoner");
    expect(screen.getByRole("button", { name: "Guardar" })).toBeEnabled();
  });

  it("saves the chain built in the form, and drops the fallback on “sem reserva”", async () => {
    const user = userEvent.setup();
    updateLlmTriageSettings.mockResolvedValue({ ok: true });
    renderPanel();

    await user.selectOptions(modelSelect(0), "deepseek-v4-pro");
    await user.selectOptions(providerSelect(1), "__none__");
    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(updateLlmTriageSettings).toHaveBeenCalledWith({
      primary: { provider: "deepseek", model: "deepseek-v4-pro" },
      fallback: null,
    });
    expect(await screen.findByText("Guardado.")).toHaveClass("text-teal");
  });

  it("reports a failed save in terracotta", async () => {
    const user = userEvent.setup();
    updateLlmTriageSettings.mockResolvedValue({
      ok: false,
      error: { code: "forbidden", message: "Sessão de admin necessária." },
    });
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Guardar" }));

    expect(await screen.findByRole("alert")).toHaveClass("text-terracotta");
  });

  it("loads the default chain with “Repor predefinição” without saving it", async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.selectOptions(providerSelect(0), "openrouter");
    await user.click(screen.getByRole("button", { name: "Repor predefinição" }));

    expect(providerSelect(0)).toHaveValue("deepseek");
    expect(modelSelect(0)).toHaveValue("deepseek-flash");
    expect(updateLlmTriageSettings).not.toHaveBeenCalled();
  });

  it("shows latency, tokens, cost and the sample returned by “Testar”", async () => {
    const user = userEvent.setup();
    testLlmModel.mockResolvedValue({
      ok: true,
      latencyMs: 412,
      tokensIn: 880,
      tokensOut: 96,
      costUsd: 0.00038,
      sample: '{"verdict":"ok"}',
    });
    renderPanel();

    await user.click(testButton(0));

    expect(testLlmModel).toHaveBeenCalledWith({ provider: "deepseek", model: "deepseek-flash" });
    const line = (await screen.findByText(/412 ms/)).parentElement;
    expect(line).toHaveTextContent("880 de entrada, 96 de saída");
    expect(line).toHaveTextContent("Respondeu");
    expect(line).toHaveTextContent("≈ 0,38 US$ por 1000 chamadas como esta");
    expect(line).toHaveTextContent('{"verdict":"ok"}');
  });

  it("shows a failed test in terracotta", async () => {
    const user = userEvent.setup();
    testLlmModel.mockResolvedValue({
      ok: false,
      error: { code: "provider_error", message: "401 unauthorized" },
    });
    renderPanel();

    await user.click(testButton(0));

    const alert = await screen.findByRole("alert");
    expect(alert.firstElementChild).toHaveClass("text-terracotta");
    expect(alert).toHaveTextContent("provider_error");
    expect(alert).toHaveTextContent("401 unauthorized");
  });
});
