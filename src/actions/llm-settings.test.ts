import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LlmError } from "@/lib/llm/types";

const getAdminUser = vi.fn();
const revalidatePath = vi.fn();
const setAppSetting = vi.fn();
const invalidateTriageSettingsCache = vi.fn();
const createProvider = vi.fn();

vi.mock("@/lib/supabase/session", () => ({ getAdminUser }));
vi.mock("next/cache", () => ({ revalidatePath }));
vi.mock("@/lib/settings/store", () => ({ setAppSetting, invalidateTriageSettingsCache }));
vi.mock("@/lib/llm/triage", () => ({ createProvider }));

const { testLlmModel, updateLlmTriageSettings } = await import("./llm-settings");

const ADMIN = { id: "00000000-0000-4000-8000-000000000001", email: "admin@example.com" };
const ENV = { ...process.env };

const CHAIN = {
  primary: { provider: "deepseek", model: "deepseek-flash" },
  fallback: { provider: "openrouter", model: "google/gemini-3.1-flash-lite" },
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  getAdminUser.mockResolvedValue(ADMIN);
  setAppSetting.mockResolvedValue(undefined);
  process.env = { ...ENV };
  process.env.DEEPSEEK_API_KEY = "ds-key";
  process.env.OPENROUTER_API_KEY = "or-key";
  process.env.GEMINI_API_KEY = "gm-key";
  delete process.env.QWEN_API_KEY;
});

afterEach(() => {
  process.env = { ...ENV };
});

describe("updateLlmTriageSettings", () => {
  it("stores the chain under llm.triage and revalidates /settings", async () => {
    const result = await updateLlmTriageSettings(CHAIN);

    expect(result).toEqual({ ok: true });
    expect(setAppSetting).toHaveBeenCalledWith("llm.triage", CHAIN, ADMIN.id);
    expect(invalidateTriageSettingsCache).toHaveBeenCalled();
    expect(revalidatePath).toHaveBeenCalledWith("/settings");
  });

  it("accepts a chain with no fallback", async () => {
    const result = await updateLlmTriageSettings({ primary: CHAIN.primary, fallback: null });

    expect(result).toEqual({ ok: true });
    expect(setAppSetting).toHaveBeenCalledWith(
      "llm.triage",
      { primary: CHAIN.primary, fallback: null },
      ADMIN.id,
    );
  });

  it("refuses a provider whose env key is absent, naming the variable", async () => {
    const result = await updateLlmTriageSettings({
      primary: { provider: "qwen", model: "qwen3.8-flash" },
      fallback: null,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("validation_failed");
    expect(result.error.message).toContain("QWEN_API_KEY");
    expect(setAppSetting).not.toHaveBeenCalled();
  });

  it("rejects a malformed chain without touching the database", async () => {
    const result = await updateLlmTriageSettings({
      primary: { provider: "anthropic", model: "" },
      fallback: null,
    } as never);

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("validation_failed");
    expect(setAppSetting).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller before touching anything", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await updateLlmTriageSettings(CHAIN);

    expect(result).toEqual({
      ok: false,
      error: { code: "unauthorized", message: "Sessão de administrador necessária." },
    });
    expect(setAppSetting).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("reports a write failure as internal_error in pt-PT and logs the raw text", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const raw =
      "torrelume settings: failed to write app_settings.llm.triage — new row violates row-level security policy";
    setAppSetting.mockRejectedValue(new Error(raw));

    const result = await updateLlmTriageSettings(CHAIN);

    expect(result).toEqual({
      ok: false,
      error: {
        code: "internal_error",
        message:
          "Não foi possível gravar a configuração dos modelos. Tenta novamente daqui a pouco.",
      },
    });
    if (!result.ok) expect(result.error.message).not.toMatch(/torrelume|app_settings|violates/);
    expect(log).toHaveBeenCalledWith(raw);
    expect(revalidatePath).not.toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("testLlmModel", () => {
  it("runs one tiny JSON completion and reports latency, tokens, cost and a clipped sample", async () => {
    const completeJson = vi.fn().mockResolvedValue({
      text: `  ${"x".repeat(400)}  `,
      usage: { input: 20, output: 12 },
    });
    createProvider.mockReturnValue({ name: "deepseek", model: "deepseek-flash", completeJson });

    const result = await testLlmModel({ provider: "deepseek", model: "deepseek-flash" });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(createProvider).toHaveBeenCalledWith("deepseek", "deepseek-flash");
    expect(result.tokensIn).toBe(20);
    expect(result.tokensOut).toBe(12);
    expect(result.sample).toHaveLength(120);
    expect(result.costUsd).toBeCloseTo((20 / 1_000_000) * 0.3 + (12 / 1_000_000) * 1.2, 12);
    expect(typeof result.latencyMs).toBe("number");

    const [prompt, opts] = completeJson.mock.calls[0] as [
      { system: string; user: string },
      { maxTokens: number; timeoutMs: number },
    ];
    expect(prompt.system).toBe("Responde só com JSON.");
    // Reasoning models (deepseek-flash) need room to think before the JSON.
    expect(opts.maxTokens).toBeGreaterThanOrEqual(1024);
    expect(opts.timeoutMs).toBe(15_000);
  });

  it("reports a null cost for a model with no published price", async () => {
    process.env.QWEN_API_KEY = "sk-sp-key";
    createProvider.mockReturnValue({
      name: "qwen",
      model: "qwen3.8-flash",
      completeJson: vi.fn().mockResolvedValue({ text: "{}", usage: { input: 5, output: 5 } }),
    });

    const result = await testLlmModel({ provider: "qwen", model: "qwen3.8-flash" });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.costUsd).toBeNull();
  });

  it("maps an LlmError kind to a pt-PT message", async () => {
    createProvider.mockReturnValue({
      name: "deepseek",
      model: "deepseek-flash",
      completeJson: vi.fn().mockRejectedValue(new LlmError("rate_limit", "deepseek", "429")),
    });

    const result = await testLlmModel({ provider: "deepseek", model: "deepseek-flash" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("rate_limit");
    expect(result.error.message).toContain("429");
  });

  it("maps a truncated reasoning answer to a budget message", async () => {
    createProvider.mockReturnValue({
      name: "deepseek",
      model: "deepseek-flash",
      completeJson: vi
        .fn()
        .mockRejectedValue(new LlmError("truncated", "deepseek", "budget reasoning")),
    });

    const result = await testLlmModel({ provider: "deepseek", model: "deepseek-flash" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("truncated");
    expect(result.error.message).toContain("maxTokens");
  });

  it("never builds a provider whose key is missing", async () => {
    const result = await testLlmModel({ provider: "qwen", model: "qwen3.8-flash" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.message).toContain("QWEN_API_KEY");
    expect(createProvider).not.toHaveBeenCalled();
  });

  it("refuses an unauthenticated caller", async () => {
    getAdminUser.mockResolvedValue(null);

    const result = await testLlmModel({ provider: "deepseek", model: "deepseek-flash" });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("unauthorized");
    expect(createProvider).not.toHaveBeenCalled();
  });
});
