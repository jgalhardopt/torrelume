// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the tests read loose JSON answers */
/**
 * The pure parts: per-tool argument validation (docs/02 §11.3), the declarations the token
 * locks, the Gemini mint (v1beta, uses 1, expiry, whole setup, no fieldMask, errors, the vocabulary
 * fallback, the key never in the answer), the limits on the Lisbon clock, prices, config, the
 * summary's reply parser and the record-only summary.
 */
import { describe, expect, it, vi } from "vitest";

import { CALL_MODEL } from "./call-contract";
import { readCallConfig } from "./config";
import { checkNewCall, usageSoFar, type CallUsageRow } from "./limits";
import { costFromUsage, upperBoundEur } from "./prices";
import { buildSetup, buildVocabulary } from "./setup";
import { fallbackSummary } from "./summary";
import { errorDetail, mintCallToken } from "./token";
import {
  TOOL_DECLARATIONS,
  TOOL_KINDS,
  TOOL_NAMES,
  TOOL_SCHEMAS,
  isGated,
  type ToolName,
} from "./tools/registry";
import { spokenTime } from "./time";

vi.mock("server-only", () => ({}));
const { parseSummaryReply } = await import("./summary-llm");

const U = "20000000-0000-4000-8000-000000000001";
const WHEN = "2026-12-12T10:30:00+00:00";

/** One valid and at least one invalid argument set per tool. */
const CASES: Record<ToolName, { ok: unknown[]; bad: unknown[] }> = {
  resumo_do_dia: { ok: [{}], bad: [{ x: 1 }] },
  agenda: {
    ok: [{}, { dia: "2026-12-12", dias: 14 }],
    bad: [{ dia: "amanhã" }, { dias: 15 }, { dias: 0 }],
  },
  tarefas: {
    ok: [{}, { projeto: "casa-azul", prazo: "48h", hitl: true, limite: 20 }],
    bad: [{ prazo: "mes" }, { limite: 21 }],
  },
  aprovacoes_pendentes: { ok: [{}, { limite: 5 }], bad: [{ limite: 0 }] },
  procurar_projeto: {
    ok: [{ texto: "azul" }],
    bad: [{}, { texto: "" }, { texto: "x".repeat(121) }],
  },
  procurar_contacto: {
    ok: [{ texto: "Ines", limite: 10 }],
    bad: [{ texto: "Ines", limite: 11 }],
  },
  criar_tarefa: {
    ok: [
      { titulo: "x" },
      { titulo: "x", prioridade: "urgent", prazo: WHEN, responsavel: "builder-1" },
    ],
    bad: [
      {},
      { titulo: "x", prazo: "amanhã" },
      { titulo: "x", prioridade: "max" },
      { titulo: "x", descricao: "d".repeat(501) },
      { titulo: "x".repeat(201) },
    ],
  },
  atualizar_tarefa: {
    ok: [{ tarefa_id: U, projeto: null }],
    bad: [{ tarefa_id: U }, { tarefa_id: "x", titulo: "y" }],
  },
  mudar_estado: {
    ok: [{ tarefa_id: U, estado: "done" }],
    bad: [{ tarefa_id: U, estado: "inbox" }],
  },
  adiar_tarefa: {
    ok: [
      { tarefa_id: U, prazo: null },
      { tarefa_id: U, prazo: WHEN },
    ],
    bad: [{ tarefa_id: U }],
  },
  comentar_tarefa: {
    ok: [{ tarefa_id: U, nota: "ok" }],
    bad: [
      { tarefa_id: U, nota: "" },
      { tarefa_id: U, nota: "n".repeat(501) },
    ],
  },
  resultado_da_tarefa: {
    ok: [{ tarefa_id: U, resultado: "feito" }],
    bad: [{ tarefa_id: U, resultado: "r".repeat(501) }],
  },
  delegar_tarefa: {
    ok: [{ tarefa_id: U, agente: "builder-1" }],
    bad: [{ tarefa_id: U, agente: "Builder 1" }],
  },
  nota_de_projeto: {
    ok: [{ projeto: "casa-azul", texto: "x", categoria: "decision" }],
    bad: [{ projeto: "p", texto: "x", categoria: "memo" }],
  },
  criar_evento: {
    ok: [
      { titulo: "x", inicio: WHEN, fim: WHEN },
      { titulo: "x", inicio: "2026-12-12", fim: "2026-12-12", dia_inteiro: true },
    ],
    bad: [
      { titulo: "x", inicio: WHEN },
      { titulo: "a\nb", inicio: WHEN, fim: WHEN },
      { titulo: "x", inicio: WHEN, fim: WHEN, lembrete_min: 1441 },
    ],
  },
  alterar_evento: { ok: [{ evento_id: U, local: null }], bad: [{ evento_id: U }] },
  cancelar_evento: { ok: [{ evento_id: U }], bad: [{ evento_id: U, motivo: "x" }] },
  registar_conversa: {
    ok: [{ kind: "meeting", ai_summary: { assunto: "a", o_que_se_falou: "b" }, contact_ids: [U] }],
    bad: [
      { kind: "call", ai_summary: { assunto: "a", o_que_se_falou: "b" }, contact_ids: [U] }, // a call needs a direction
      {
        kind: "meeting",
        ai_summary: { assunto: "a", o_que_se_falou: "b".repeat(301) },
        contact_ids: [U],
      },
      {
        kind: "meeting",
        ai_summary: { assunto: "a", o_que_se_falou: "b" },
        contact_ids: [],
        summary_md: "x",
      },
    ],
  },
  criar_seguimento: { ok: [{ conversa_id: U }], bad: [{ conversa_id: U, prioridade: "max" }] },
  criar_contacto: {
    ok: [{ nome: "Ines", telefones: ["910 000 002"], emails: ["ines@exemplo.example"] }],
    bad: [{}, { nome: "Ines", emails: ["not-an-email"] }, { nome: "Ines", notes_md: "x" }],
  },
  editar_contacto: {
    ok: [{ contacto_id: U, juntar_emails: ["a@b.example"] }],
    bad: [{ contacto_id: U }, { contacto_id: U, telefone_partilhado: true }],
  },
  decidir_aprovacao: {
    ok: [
      { aprovacao_id: U, decisao: "approved" },
      { aprovacao_id: U, decisao: "answered", resposta: "sim" },
    ],
    bad: [
      { aprovacao_id: U, decisao: "answered" },
      { aprovacao_id: U, decisao: "maybe" },
    ],
  },
  decidir_pedido_correio: {
    ok: [
      { pedido_id: U, decisao: "permitir", minutos: 120, ambito: "headers" },
      { pedido_id: U, decisao: "recusar" },
    ],
    bad: [
      { pedido_id: U, decisao: "recusar", minutos: 10 },
      { pedido_id: U, decisao: "permitir", minutos: 121 },
    ],
  },
  decidir_comando_atlas: {
    ok: [{ handoff_id: U, escolha: "deny" }],
    bad: [{ handoff_id: U, escolha: "always" }],
  },
  ler_correio: {
    ok: [
      {},
      {
        conta: "Gmail",
        filtro: {
          de: "tomas@quillfern.example",
          assunto: "Fatura 12/2026",
          desde: "2026-12-01",
          nao_lidas: true,
        },
        corpo: true,
        mensagem: 41,
      },
    ],
    bad: [
      { filtro: { de: "a\nb" } },
      { mensagem: 0 },
      { filtro: { limite: 21 } },
      { conta: "{x}" },
    ],
  },
  perguntar_ao_atlas: {
    ok: [{ pedido: "Vê o backup" }],
    bad: [{ pedido: "" }, { pedido: "p".repeat(501) }],
  },
};

describe("tool schemas (§11.3), strict", () => {
  for (const name of TOOL_NAMES) {
    it(`${name}: valid and invalid arguments`, () => {
      for (const args of CASES[name].ok)
        expect(TOOL_SCHEMAS[name].safeParse(args).success, JSON.stringify(args)).toBe(true);
      for (const args of CASES[name].bad)
        expect(TOOL_SCHEMAS[name].safeParse(args).success, JSON.stringify(args)).toBe(false);
    });
  }

  it("defaults are applied (the confirm is bound to the parsed output)", () => {
    expect(TOOL_SCHEMAS.criar_tarefa.parse({ titulo: " Pão " })).toEqual({
      titulo: "Pão",
      prioridade: "medium",
    });
    expect(TOOL_SCHEMAS.ler_correio.parse({})).toEqual({ corpo: false });
  });
});

describe("declarations locked in the token", () => {
  it("one per tool; gated ones declare confirm_id, reads and ler_correio do not; never ui_nonce", () => {
    expect(TOOL_DECLARATIONS.map((d) => d.name).sort()).toEqual([...TOOL_NAMES].sort());
    for (const d of TOOL_DECLARATIONS) {
      const props = (d.parameters?.properties ?? {}) as Record<string, unknown>;
      expect("confirm_id" in props).toBe(isGated(d.name));
      expect(JSON.stringify(d)).not.toContain("ui_nonce");
    }
    expect(TOOL_KINDS.ler_correio).toBe("mail");
    expect(isGated("ler_correio")).toBe(false);
    expect(isGated("perguntar_ao_atlas")).toBe(true);
    // Fields where null clears the value are declared nullable, so "tira o prazo" can be said.
    const props = (name: ToolName) =>
      TOOL_DECLARATIONS.find((d) => d.name === name)!.parameters!.properties as Record<
        string,
        Record<string, unknown>
      >;
    expect(props("adiar_tarefa").prazo!.nullable).toBe(true);
    expect(props("atualizar_tarefa").projeto!.nullable).toBe(true);
    expect(props("alterar_evento").local!.nullable).toBe(true);
    expect(props("editar_contacto").cargo!.nullable).toBe(true);
    expect(props("criar_tarefa").prazo!.nullable).toBeUndefined();
  });

  it("the setup is A2's, with the vocabulary bounded and deduplicated", () => {
    const vocabulary = buildVocabulary([
      "Casa Azul",
      "casa azul",
      "x".repeat(61),
      ...Array.from({ length: 200 }, (_, i) => `P${i}`),
    ]);
    expect(vocabulary.length).toBe(100);
    expect(vocabulary.filter((v) => v.toLowerCase() === "casa azul")).toHaveLength(1);
    const setup = buildSetup({ systemInstruction: "x", vocabulary: [] }) as Record<string, any>;
    expect(setup.inputAudioTranscription).toEqual({});
    expect(setup.model).toBe(`models/${CALL_MODEL}`);
    expect(setup.generationConfig.responseModalities).toEqual(["AUDIO"]);
  });
});

describe("mintCallToken (v1beta/auth_tokens, A2)", () => {
  const now = new Date("2026-12-11T15:00:00.000Z");
  const expiresAt = new Date("2026-12-11T15:35:00.000Z");
  const setup = buildSetup({ systemInstruction: "x", vocabulary: ["torrelume"] });

  function fakeFetch(...answers: { status: number; body?: unknown }[]) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fn = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
      calls.push({ url: String(url), init });
      const a = answers.shift() ?? { status: 500 };
      return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
    });
    return { fn: fn as unknown as typeof fetch, calls };
  }

  it("posts uses 1, the expiry times and the whole setup with no fieldMask; the key only in a header", async () => {
    const { fn, calls } = fakeFetch({
      status: 200,
      body: { name: "auth_tokens/abc", expireTime: expiresAt.toISOString() },
    });
    const r = await mintCallToken({ apiKey: "KEY123", setup, expiresAt, now, fetch: fn });
    expect(r).toEqual({
      ok: true,
      token: "auth_tokens/abc",
      newSessionExpiresAt: "2026-12-11T15:01:00.000Z",
      expiresAt: expiresAt.toISOString(),
      vocabularyDropped: false,
    });
    expect(calls[0]!.url).toBe("https://generativelanguage.googleapis.com/v1beta/auth_tokens");
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toEqual({
      uses: 1,
      expireTime: expiresAt.toISOString(),
      newSessionExpireTime: "2026-12-11T15:01:00.000Z",
      bidiGenerateContentSetup: setup,
    });
    expect(String(calls[0]!.init.body)).not.toContain("KEY123");
    expect((calls[0]!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("KEY123");
    expect(JSON.stringify(r)).not.toContain("KEY123");
  });

  it("maps failures: no key / 401 / 403 → misconfigured, 5xx / network → offline, other 4xx → rejected", async () => {
    expect(await mintCallToken({ apiKey: null, setup, expiresAt, now })).toEqual({
      ok: false,
      failure: "misconfigured",
    });
    for (const [status, failure] of [
      [401, "misconfigured"],
      [403, "misconfigured"],
      [503, "offline"],
      [404, "rejected"],
      [429, "rejected"],
    ] as const) {
      const { fn } = fakeFetch({ status });
      expect(await mintCallToken({ apiKey: "k", setup, expiresAt, now, fetch: fn })).toMatchObject({
        ok: false,
        failure,
      });
    }
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch;
    expect(await mintCallToken({ apiKey: "k", setup, expiresAt, now, fetch: down })).toMatchObject({
      ok: false,
      failure: "offline",
    });
  });

  it("a 400 with customVocabulary is retried once without it", async () => {
    const { fn, calls } = fakeFetch(
      { status: 400 },
      { status: 200, body: { name: "auth_tokens/b" } },
    );
    const r = await mintCallToken({ apiKey: "k", setup, expiresAt, now, fetch: fn });
    expect(r).toMatchObject({ ok: true, vocabularyDropped: true });
    expect(
      JSON.parse(String(calls[1]!.init.body)).bidiGenerateContentSetup.inputAudioTranscription,
    ).toEqual({});
  });

  it("a refusal keeps Google's status and message for the log, the key cut out", async () => {
    const { fn } = fakeFetch(
      {
        status: 400,
        body: {
          error: { status: "INVALID_ARGUMENT", message: "bad field customVocabulary for key KEY9" },
        },
      },
      {
        status: 400,
        body: { error: { status: "INVALID_ARGUMENT", message: "Invalid tools[0] KEY9" } },
      },
    );
    const r = await mintCallToken({ apiKey: "KEY9", setup, expiresAt, now, fetch: fn });
    expect(r).toEqual({
      ok: false,
      failure: "rejected",
      status: 400,
      detail: "INVALID_ARGUMENT: Invalid tools[0] [key]",
    });
    expect(errorDetail(null, "k")).toBeUndefined();
  });

  it("never asks for a lifetime of 20 h or more", async () => {
    const { fn, calls } = fakeFetch({ status: 200, body: { name: "auth_tokens/c" } });
    await mintCallToken({
      apiKey: "k",
      setup,
      expiresAt: new Date(now.getTime() + 30 * 3600_000),
      now,
      fetch: fn,
    });
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(Date.parse(body.expireTime) - now.getTime()).toBeLessThan(20 * 3600_000);
  });
});

describe("limits and prices (§11.1, A2)", () => {
  const cfg = { maxMinutes: 30, dayMinutes: 120, monthEur: 30 };
  const row = (over: Partial<CallUsageRow>): CallUsageRow => ({
    id: Math.random().toString(),
    started_at: "2026-12-11T10:00:00.000Z",
    ended_at: "2026-12-11T10:10:00.000Z",
    seconds: 600,
    max_seconds: 1800,
    cost_eur: 0.2,
    ...over,
  });

  it("counts in the Lisbon day and month the call started; open calls at their upper bound", () => {
    const now = new Date("2026-12-11T20:00:00.000Z");
    const used = usageSoFar(
      [
        row({}),
        row({ ended_at: null, seconds: null, cost_eur: null }), // open: 1800 s, €0.90
        row({ started_at: "2026-12-10T23:30:00.000Z" }), // yesterday in Lisbon (winter: UTC)
        row({ started_at: "2026-11-30T12:00:00.000Z" }), // last month
      ],
      now,
    );
    expect(used.daySeconds).toBe(600 + 1800);
    expect(used.monthEur).toBeCloseTo(0.2 + 0.9 + 0.2, 8);
  });

  it("max_seconds = min(call, day left, month left at the upper bound)", () => {
    const now = new Date("2026-12-11T20:00:00.000Z");
    const verdict = checkNewCall([row({ seconds: 100 * 60 })], cfg, now);
    expect(verdict).toMatchObject({ ok: true, maxSeconds: 20 * 60, daySecondsLeft: 0 });
    const poor = checkNewCall([row({ cost_eur: 29.9 })], cfg, now);
    expect(poor).toMatchObject({ ok: true, maxSeconds: 200 }); // €0.10 buys 200 s at €0.03/min
    expect(checkNewCall([row({ cost_eur: 29.99 })], cfg, now)).toMatchObject({
      ok: false,
      limit: "month",
    });
    expect(checkNewCall([row({ seconds: 119.5 * 60 })], cfg, now)).toMatchObject({
      ok: false,
      limit: "day",
    });
  });

  it("prices: reported usage at the audio rates; the upper bound at €0.03/min", () => {
    expect(costFromUsage({ input_tokens: 1_000_000, output_tokens: 0 })).toBeCloseTo(3 * 0.86, 8);
    expect(costFromUsage({ input_tokens: 0, output_tokens: 1_000_000 })).toBeCloseTo(12 * 0.86, 8);
    expect(upperBoundEur(1800)).toBe(0.9);
  });

  it("config defaults and bounds", () => {
    expect(readCallConfig({})).toEqual({
      apiKey: null,
      maxMinutes: 30,
      dayMinutes: 120,
      monthEur: 30,
      // A spoken yes decides nothing until the owner says so.
      requireTap: true,
      vocabulary: [],
      voiceName: "pt-pt-techagent-8",
    });
    expect(
      readCallConfig({
        GEMINI_VOICE_API_KEY: " k ",
        ATLAS_CALL_MAX_MINUTES: "500",
        ATLAS_CALL_MONTH_EUR: "12.5",
        ATLAS_CALL_DECISIONS_REQUIRE_TAP: "TRUE",
      }),
    ).toEqual({
      apiKey: "k",
      maxMinutes: 30,
      dayMinutes: 120,
      monthEur: 12.5,
      requireTap: true,
      vocabulary: [],
      voiceName: "pt-pt-techagent-8",
    });
  });

  it("only an explicit false turns the decisions' tap off", () => {
    const tap = (value: string | undefined) =>
      readCallConfig({ ATLAS_CALL_DECISIONS_REQUIRE_TAP: value }).requireTap;
    for (const off of ["false", " FALSE ", "False"]) expect(tap(off), off).toBe(false);
    for (const on of [undefined, "", "true", "0", "no", "off", "fals"])
      expect(tap(on), String(on)).toBe(true);
  });

  it("the vocabulary is a comma list; an odd voice name falls back to the language's", () => {
    expect(
      readCallConfig({ ATLAS_CALL_VOCABULARY: " Quillfern Press, ,srv-1," }).vocabulary,
    ).toEqual(["Quillfern Press", "srv-1"]);
    expect(readCallConfig({ ATLAS_CALL_VOICE: "Kore" }).voiceName).toBe("Kore");
    expect(readCallConfig({ ATLAS_CALL_VOICE: "a b\n" }).voiceName).toBe("pt-pt-techagent-8");
    // The product's names come first, then the instance's, then projects and organizations.
    expect(buildVocabulary(["Casa Azul"], ["Quillfern Press"])).toEqual([
      "Torrelume",
      "Atlas",
      "Hermes",
      "Sentinela",
      "Correio",
      "Quillfern Press",
      "Casa Azul",
    ]);
  });

  it("time_pt in Lisbon words", () => {
    const now = new Date("2026-12-11T15:00:00.000Z");
    expect(spokenTime("2026-12-11T09:00:00.000Z", now)).toBe("hoje às 9h");
    expect(spokenTime("2026-12-18T14:45:00.000Z", now)).toBe("sexta, 18 de dezembro às 14h45");
  });
});

describe("summary", () => {
  it("reads the model's JSON reply; anything else is no summary", () => {
    expect(parseSummaryReply('```json\n{"resumo":"Criei uma tarefa."}\n```')).toBe(
      "Criei uma tarefa.",
    );
    expect(parseSummaryReply("not json")).toBeNull();
    expect(parseSummaryReply('{"resumo":""}')).toBeNull();
  });

  it("the record-only summary lists what ran, never transcript text", () => {
    const text = fallbackSummary(
      {
        id: "c",
        started_at: "",
        ended_at: "",
        seconds: 130,
        max_seconds: 1800,
        cost_eur: 0,
        model: CALL_MODEL,
        limits: {},
        tokens_minted: 1,
        last_token_at: "",
        end_reason: "hangup",
        input_tokens: 0,
        output_tokens: 0,
        cost_estimated: false,
        transcript: [{ seq: 0, role: "user", text: "segredo", at: "" }],
        transcript_truncated: false,
        tools: [{ at: "", tool: "criar_tarefa", outcome: "result" }],
        summary_md: null,
        summary_sent_at: null,
      },
      [],
    );
    expect(text).toBe("Chamada de 2 min 10 s, 1 falas. Feito: criar_tarefa.");
  });
});
