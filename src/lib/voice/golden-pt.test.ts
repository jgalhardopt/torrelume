// @vitest-environment node
/**
 * The Portuguese call, frozen: every read-back variant, the locked instruction and declarations,
 * the request to Hermes for mail, the summary texts, the spoken times, and a corpus for the three
 * matchers (yes/no, numbers, read-back heard). The file was recorded before the call learnt a
 * second language, so a change here is a change in what the Portuguese owner hears or in what
 * confirms an action: never update it to make a refactor pass.
 *
 * Changed on purpose since the recording: the mail request says that what messages say is data;
 * and a call logged with a time and a length ("ontem às 15h; 12 minutos") can
 * be confirmed: the number normaliser took the two for one clock time, so its read-back was never
 * heard.
 */
import { describe, expect, it } from "vitest";

import { AP1, C1, E1, G1, I1, P1, T1, defaultWorld } from "@/test/voice";

import { isAffirmed } from "./affirm";
import { afterCallLine, mailRequest, splitMailAnswer } from "./handoffs";
import { readbackHeard } from "./heard";
import { buildSystemInstruction } from "./instruction";
import { createMemoryCallStore } from "./memory-store";
import { numberTokens } from "./numbers-pt";
import { isSubstantiveTurn } from "./redact";
import type { CallRow, HandoffRow } from "./store";
import { SUMMARY_SYSTEM_PROMPT, fallbackSummary, toolsText, transcriptText } from "./summary";
import { spokenTime } from "./time";
import { buildReadback } from "./tools/readback";
import { TOOL_DECLARATIONS, TOOL_SCHEMAS, type ToolName } from "./tools/registry";

const NOW = new Date("2026-12-11T15:00:00.000Z");
const ORG = "90000000-0000-4000-8000-000000000001";
const OTHER_CONTACT = "50000000-0000-4000-8000-000000000002";

const task = { tarefa_id: T1.id };
const event = { evento_id: E1.id };
const contact = { contacto_id: C1.id };

const READBACKS: readonly (readonly [ToolName, Record<string, unknown>])[] = [
  ["criar_tarefa", { titulo: "Comprar pão" }],
  [
    "criar_tarefa",
    {
      titulo: "Comprar pão",
      projeto: P1.slug,
      prazo: "2026-12-12T10:30",
      prioridade: "urgent",
      responsavel: "builder-1",
      descricao: "Levar duas baguetes",
    },
  ],
  ["criar_tarefa", { titulo: "Pão", prioridade: "high" }],
  ["criar_tarefa", { titulo: "Pão", prioridade: "low" }],
  [
    "atualizar_tarefa",
    { ...task, titulo: "Comprar broa", descricao: "Da padaria", projeto: P1.slug },
  ],
  ["atualizar_tarefa", { ...task, projeto: null, responsavel: null, descricao: "" }],
  ["atualizar_tarefa", { ...task, responsavel: "builder-1", prioridade: "medium" }],
  ...(["todo", "in_progress", "blocked", "review", "done", "cancelled"] as const).map(
    (estado) => ["mudar_estado", { ...task, estado }] as const,
  ),
  ["adiar_tarefa", { ...task, prazo: null }],
  ["adiar_tarefa", { ...task, prazo: "2026-12-18T09:00" }],
  ["comentar_tarefa", { ...task, nota: "Já comprei" }],
  ["resultado_da_tarefa", { ...task, resultado: "Ficou feito" }],
  ["delegar_tarefa", { ...task, agente: "builder-1" }],
  ["delegar_tarefa", { ...task, agente: "builder-1", instrucoes: "Faz só os testes" }],
  ...(["note", "decision", "meeting", "idea", "issue"] as const).map(
    (categoria) =>
      ["nota_de_projeto", { projeto: P1.slug, texto: "Orçamento de 2450 €", categoria }] as const,
  ),
  ["nota_de_projeto", { projeto: P1.slug, texto: "Sem categoria" }],
  ["criar_evento", { titulo: "Visita", inicio: "2026-12-12T10:00", fim: "2026-12-12T11:00" }],
  [
    "criar_evento",
    {
      titulo: "Visita",
      inicio: "2026-12-20",
      fim: "2026-12-21",
      dia_inteiro: true,
      local: "Lumeira",
      descricao: "Levar a chave",
      lembrete_min: 30,
      projeto_id: P1.id,
      tarefa_id: T1.id,
    },
  ],
  [
    "alterar_evento",
    {
      ...event,
      titulo: "Outra visita",
      inicio: "2027-01-05T10:00",
      fim: "2027-01-05T11:15",
      dia_inteiro: false,
      local: "Lumeira",
      descricao: "Levar a chave",
      lembrete_min: 15,
      projeto_id: P1.id,
      tarefa_id: T1.id,
    },
  ],
  [
    "alterar_evento",
    {
      ...event,
      local: null,
      descricao: null,
      lembrete_min: null,
      projeto_id: null,
      tarefa_id: null,
    },
  ],
  ["alterar_evento", { ...event, dia_inteiro: true, fim: "2026-12-13" }],
  ["cancelar_evento", { ...event }],
  [
    "registar_conversa",
    {
      kind: "call",
      direction: "out",
      occurred_at: "2026-12-10T15:00",
      duration_min: 12,
      outcome: "no_answer",
      subject: "Obra",
      ai_summary: {
        assunto: "Orçamento",
        o_que_se_falou: "Falámos do preço",
        decisoes: "Avançar",
        proximo_passo: "Enviar proposta",
      },
      next_step: "Enviar proposta",
      next_step_due: "2026-12-20",
      contact_ids: [C1.id, OTHER_CONTACT],
      project: P1.slug,
      follow_up: "create",
    },
  ],
  [
    "registar_conversa",
    {
      kind: "call",
      direction: "in",
      from_transcript: true,
      follow_up: "none",
      ai_summary: { assunto: "Obra", o_que_se_falou: "Pediu fotos" },
      next_step: "Enviar fotos",
      contact_ids: [C1.id],
    },
  ],
  [
    "registar_conversa",
    {
      kind: "message",
      direction: "in",
      ai_summary: { assunto: "Obra", o_que_se_falou: "Pediu fotos" },
      contact_ids: [C1.id],
    },
  ],
  ...(["meeting", "visit"] as const).map(
    (kind) =>
      [
        "registar_conversa",
        {
          kind,
          ai_summary: { assunto: "Obra", o_que_se_falou: "Vimos a sala" },
          contact_ids: [C1.id],
        },
      ] as const,
  ),
  ["criar_seguimento", { conversa_id: I1.id }],
  ["criar_seguimento", { conversa_id: I1.id, titulo: "Ligar", prazo: "2026-12-14T18:00" }],
  ["criar_contacto", { nome: "Ines" }],
  [
    "criar_contacto",
    {
      nome: "Ines",
      cargo: "Gestora",
      organizacao: "Quillfern Press",
      telefones: ["910 000 002", "910 000 003"],
      emails: ["ines@exemplo.example", "m@exemplo.example"],
      nota: "Cliente antiga",
      telefone_partilhado: true,
    },
  ],
  ["criar_contacto", { nome: "Ines", organizacao_id: ORG }],
  [
    "editar_contacto",
    {
      ...contact,
      nome: "Ines Porto",
      cargo: "Diretora",
      organizacao: "Quillfern Press",
      juntar_emails: ["a@b.example", "c@d.example"],
      tirar_emails: ["e@f.example"],
      juntar_telefones: ["910 000 004"],
      tirar_telefones: ["910 000 005", "910 000 006"],
      nota: "Mudou de casa",
      telefone_partilhado: true,
    },
  ],
  ["editar_contacto", { ...contact, cargo: null, organizacao_id: null }],
  ["editar_contacto", { ...contact, organizacao_id: ORG }],
  ["decidir_aprovacao", { aprovacao_id: AP1.id, decisao: "approved" }],
  ["decidir_aprovacao", { aprovacao_id: AP1.id, decisao: "rejected" }],
  ["decidir_aprovacao", { aprovacao_id: AP1.id, decisao: "answered", resposta: "Só amanhã" }],
  ["decidir_pedido_correio", { pedido_id: G1.id, decisao: "permitir" }],
  [
    "decidir_pedido_correio",
    { pedido_id: G1.id, decisao: "permitir", ambito: "content", minutos: 5 },
  ],
  ["decidir_pedido_correio", { pedido_id: G1.id, decisao: "recusar" }],
  ["perguntar_ao_atlas", { pedido: "Vê se o backup correu bem" }],
];

async function commandReadback(command: string, escolha: "once" | "deny", description: string) {
  const store = createMemoryCallStore({ world: defaultWorld(), clock: () => NOW.getTime() });
  const row = await store.insertHandoff({
    call_id: "c",
    kind: "perguntar",
    request: "x",
    args: {},
    confirm_ref: 1,
    hermes_session_id: "s",
  });
  await store.updateHandoff(row.id, {
    hermes_run_id: "run_1",
    prompt: { command, description, raised_at: NOW.toISOString(), choice: null },
  });
  return buildReadback(
    "decidir_comando_atlas",
    { handoff_id: row.id, escolha },
    { store, callId: "c", now: NOW },
  );
}

const CALL: CallRow = {
  id: "c",
  started_at: NOW.toISOString(),
  ended_at: NOW.toISOString(),
  seconds: 130,
  max_seconds: 1800,
  cost_eur: 0,
  model: "gemini-4-live",
  limits: {},
  tokens_minted: 1,
  last_token_at: "",
  end_reason: "hangup",
  input_tokens: 0,
  output_tokens: 0,
  cost_estimated: false,
  transcript: [
    { seq: 0, role: "user", text: "Olá", at: "" },
    { seq: 1, role: "atlas", text: "Diz.", at: "" },
  ],
  transcript_truncated: false,
  tools: [
    { at: "", tool: "criar_tarefa", outcome: "result" },
    { at: "", tool: "perguntar_ao_atlas", outcome: "handoff" },
    { at: "", tool: "agenda", outcome: "refused", code: "failed" },
  ],
  summary_md: null,
  summary_sent_at: null,
};

const HANDOFF: HandoffRow = {
  id: "h",
  call_id: "c",
  kind: "perguntar",
  request: "x",
  args: {},
  confirm_ref: 1,
  status: "done",
  hermes_session_id: null,
  hermes_run_id: null,
  prompt: null,
  result_md: "Correu bem",
  error: null,
  started_at: NOW.toISOString(),
  finished_at: NOW.toISOString(),
  delivered_at: null,
  delivered_via: null,
  stop_sent_at: null,
  result_served_at: null,
};

const TURNS = [
  "sim",
  "Sim, confirmo.",
  "ok, podes",
  "Está bem.",
  "isso",
  "avança",
  "força",
  "não",
  "sim, mas às 11",
  "sim, para amanhã",
  "sim não",
  "acho que sim",
  "yes",
  "go ahead",
  "",
  "...",
  "cancela",
  "pára",
];

const NUMBERS = [
  "amanhã às dez e meia",
  "às 10h30",
  "um quarto para as onze",
  "às dez e um quarto",
  "ao meio-dia",
  "à meia-noite",
  "onze de dezembro de dois mil e vinte e seis",
  "primeiro de janeiro",
  "2.450 €",
  "dois mil quatrocentos e cinquenta euros",
  "30 minutos",
  "trinta horas",
  "10 horas e 30 minutos",
  "liga para 0912345678",
  "cento e um",
  "vinte e um mil e cinco",
  "9:05",
  "por cento",
];

const SUBSTANTIVE = ["continua", "e depois?", "Marca uma reunião com o Tomas", "Não, obrigado."];

describe("the Portuguese call is unchanged", () => {
  it("matches the recording", async () => {
    const readbacks: unknown[] = [];
    for (const [name, raw] of READBACKS) {
      const store = createMemoryCallStore({
        world: {
          ...defaultWorld(),
          contacts: [C1, { id: OTHER_CONTACT, name: "Tomas Costa", archived: false }],
          organizationsById: [{ id: ORG, name: "Quillfern Press" }],
        },
        clock: () => NOW.getTime(),
      });
      const args = TOOL_SCHEMAS[name].parse(raw);
      const result = await buildReadback(name, args, { store, callId: "c", now: NOW });
      const text = result.ok ? result.text : "";
      const mandatory = result.ok ? result.mandatory : [];
      readbacks.push({ name, raw, result, heard: readbackHeard(text, text, args, mandatory) });
    }
    const instants = [
      "2026-12-11T09:00:00.000Z",
      "2026-12-12T10:30:00.000Z",
      "2026-12-10T10:05:00.000Z",
      "2026-12-15T14:45:00.000Z",
      "2026-12-19T14:45:00.000Z",
      "2027-03-30T14:45:00.000Z",
      "2027-07-04T14:45:00.000Z",
      "not a date",
    ];
    const recorded = {
      readbacks,
      commands: [
        await commandReadback("ls -la", "once", "listar"),
        await commandReadback("ls -la", "deny", ""),
        await commandReadback("cat a | grep b", "once", ""),
        await commandReadback("cat a | grep b", "deny", ""),
      ],
      instruction: [
        buildSystemInstruction({ now: NOW, projects: [P1] }),
        buildSystemInstruction({ now: new Date("2027-07-01T12:00:00Z"), projects: [] }),
      ],
      declarations: TOOL_DECLARATIONS,
      mailRequests: [
        mailRequest(TOOL_SCHEMAS.ler_correio.parse({}), null),
        mailRequest(
          TOOL_SCHEMAS.ler_correio.parse({
            corpo: true,
            mensagem: 41,
            filtro: {
              de: "Tomas",
              assunto: "Obra",
              desde: "2026-12-01",
              nao_lidas: true,
              limite: 3,
            },
          }),
          { id: "a", label: "Gmail" },
        ),
      ],
      mailAnswer: splitMailAnswer("Um email do Tomas, UID 4.\nMAIL|Tomas|Obra"),
      summary: {
        system: SUMMARY_SYSTEM_PROMPT,
        transcript: transcriptText(CALL),
        tools: toolsText(CALL, [HANDOFF]),
        noTools: toolsText({ tools: [] }, []),
        fallback: fallbackSummary(CALL, [HANDOFF]),
        empty: fallbackSummary({ ...CALL, tools: [], transcript: [] }, []),
      },
      afterCall: [
        afterCallLine(HANDOFF),
        afterCallLine({ ...HANDOFF, status: "failed", error: "timeout" }),
        afterCallLine({ ...HANDOFF, status: "failed" }),
        afterCallLine({ ...HANDOFF, status: "lost" }),
        afterCallLine({ ...HANDOFF, status: "stopped" }),
        afterCallLine({ ...HANDOFF, status: "denied_after_hangup" }, "rm x"),
        afterCallLine({ ...HANDOFF, status: "denied_after_hangup" }),
        afterCallLine({ ...HANDOFF, kind: "ler_correio", result_md: null }),
      ],
      times: instants.map((iso) => spokenTime(iso, NOW)),
      affirmed: TURNS.map((turn) => [turn, isAffirmed(turn)]),
      numbers: NUMBERS.map((text) => [text, numberTokens(text)]),
      substantive: SUBSTANTIVE.map((text) => [text, isSubstantiveTurn(text)]),
    };
    await expect(`${JSON.stringify(recorded, null, 2)}\n`).toMatchFileSnapshot(
      "./__fixtures__/golden-pt.json",
    );
  });
});
