/**
 * The call's tools, v1 (docs/02 §11.3, ADR-0029 D4 + A1 (3), ADR-0027 A5).
 *
 * One Zod schema per tool (strict objects, strings trimmed; the route parses `args` with it and the
 * gate binds the confirm id to its OUTPUT, defaults applied) and the Gemini function declaration
 * the token locks (`setup.ts`). Declarations are kept terse on purpose: every token of the setup is
 * re-billed on every generation.
 *
 * Kinds:
 *   read      no gate (`confirm_id` / `user_turn` ignored)
 *   write     gated, runs through the Agent API service layer as the `atlas` identity
 *   decision  gated, runs as the owner (`approval_voice_decide`, `mail_grant_voice_decide`, the Hermes
 *             approval route); the read-back also issues a "Confirmar" tap nonce
 *   mail      `ler_correio`: a server-owned hand-off, no gate (it reads, only when the owner asks)
 *   ask       `perguntar_ao_atlas`: a server-owned hand-off, gated (free text)
 *
 * `confirm_id` is declared on every gated tool because the model can only send it inside the
 * function call's arguments; the route lifts it out of `args` before the strict parse (the relay
 * may also send it top-level, which wins).
 */
import { tr } from "@/i18n/voice";
import { z } from "zod";

import { aiSummarySchema } from "@/lib/crm/ai-summary";
import { logInteractionSchema } from "@/lib/agent-api/crm";
import { contactNameSchema, emailSchema, orgNameSchema } from "@/lib/crm/schema";
import { when as calendarWhen } from "@/lib/calendar/schema";
import { zonedDateTime } from "@/lib/calendar/time";
import { timeZone } from "@/i18n/config";

import { zoneCity } from "../time";

export type ToolKind = "read" | "write" | "decision" | "mail" | "ask";

/* ----------------------------------------------------------------------------------------------
 * Schema pieces
 * -------------------------------------------------------------------------------------------- */

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
/** One line: no control characters (the `ler_correio` values go into a fixed request). */
const oneLine = (min: number, max: number) =>
  text(min, max).refine((s) => !/[\p{Cc}\p{Cf}]/u.test(s), tr("One line only"));
const ref = text(1, 200);
/**
 * Free text the action writes is read back IN FULL (never cut), so it is capped at what a read-back
 * can say: §11.3's longer maxima are tightened to this for voice (the whole
 * read-back must also fit the confirm row's 1000 characters, else the call is refused, readback.ts).
 */
export const SPOKEN_TEXT_MAX = 500;
const spoken = (min = 1) => text(min, SPOKEN_TEXT_MAX);
const slug = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9_:-]{0,63}$/);
const isoOffset = z.iso.datetime({ offset: true });

/**
 * Times are wall time in the instance's zone (real-API probe, 12 Dec 2026: the model sent
 * "…T10:30:00Z" for "tomorrow at half past ten", which is off by the zone's offset). A time with no
 * offset, or with "Z", is read as wall time there and becomes the true instant; an explicit
 * "+01:00" stays as sent. The declarations say "Lisbon time, no time zone" (the zone's city).
 */
const LOCAL_TIME_RE = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d(?:\.\d+)?)?Z?$/;
export function asWallTime(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const m = LOCAL_TIME_RE.exec(value.trim());
  return m ? zonedDateTime(m[1]!, `${m[2]}:${m[3]}`, timeZone()).toISOString() : value;
}
const wallInstant = z.preprocess(asWallTime, isoOffset);
const wallWhen = z.preprocess(asWallTime, calendarWhen);
const priority = z.enum(["urgent", "high", "medium", "low"]);
const atLeastOne =
  (except: readonly string[]) =>
  (value: Record<string, unknown>): boolean =>
    Object.entries(value).some(([key, field]) => !except.includes(key) && field !== undefined);
const ONE = { message: tr("Nothing to change") };

/* ----------------------------------------------------------------------------------------------
 * Schemas, per tool
 * -------------------------------------------------------------------------------------------- */

export const TOOL_SCHEMAS = {
  // Read
  resumo_do_dia: z.strictObject({}),
  agenda: z.strictObject({
    dia: z.iso.date().optional(),
    dias: z.number().int().min(1).max(14).default(1),
  }),
  tarefas: z.strictObject({
    projeto: ref.optional(),
    prazo: z.enum(["hoje", "48h", "semana"]).optional(),
    hitl: z.boolean().optional(),
    limite: z.number().int().min(1).max(20).default(10),
  }),
  aprovacoes_pendentes: z.strictObject({ limite: z.number().int().min(1).max(20).default(10) }),
  procurar_projeto: z.strictObject({ texto: text(1, 120) }),
  procurar_contacto: z.strictObject({
    texto: text(1, 120),
    limite: z.number().int().min(1).max(10).default(5),
  }),

  // Write (gated)
  criar_tarefa: z.strictObject({
    titulo: text(1, 200),
    descricao: z.string().trim().max(SPOKEN_TEXT_MAX).optional(),
    projeto: ref.optional(),
    prioridade: priority.default("medium"),
    prazo: wallInstant.optional(),
    responsavel: slug.optional(),
  }),
  atualizar_tarefa: z
    .strictObject({
      tarefa_id: z.uuid(),
      titulo: text(1, 200).optional(),
      descricao: z.string().trim().max(SPOKEN_TEXT_MAX).optional(),
      projeto: ref.nullable().optional(),
      responsavel: slug.nullable().optional(),
      prioridade: priority.optional(),
    })
    .refine(atLeastOne(["tarefa_id"]), ONE),
  mudar_estado: z.strictObject({
    tarefa_id: z.uuid(),
    estado: z.enum(["todo", "in_progress", "blocked", "review", "done", "cancelled"]),
  }),
  adiar_tarefa: z.strictObject({ tarefa_id: z.uuid(), prazo: wallInstant.nullable() }),
  comentar_tarefa: z.strictObject({ tarefa_id: z.uuid(), nota: spoken() }),
  resultado_da_tarefa: z.strictObject({ tarefa_id: z.uuid(), resultado: spoken() }),
  delegar_tarefa: z.strictObject({
    tarefa_id: z.uuid(),
    agente: slug,
    instrucoes: z.string().trim().max(SPOKEN_TEXT_MAX).optional(),
  }),
  nota_de_projeto: z.strictObject({
    projeto: ref,
    texto: spoken(),
    categoria: z.enum(["note", "decision", "meeting", "idea", "issue"]).optional(),
  }),
  criar_evento: z.strictObject({
    titulo: oneLine(1, 200),
    inicio: wallWhen,
    fim: wallWhen,
    dia_inteiro: z.boolean().optional(),
    local: oneLine(1, 300).optional(),
    descricao: z.string().trim().max(SPOKEN_TEXT_MAX).optional(),
    lembrete_min: z.number().int().min(0).max(1440).optional(),
    projeto_id: z.uuid().optional(),
    tarefa_id: z.uuid().optional(),
  }),
  alterar_evento: z
    .strictObject({
      evento_id: z.uuid(),
      titulo: oneLine(1, 200).optional(),
      inicio: wallWhen.optional(),
      fim: wallWhen.optional(),
      dia_inteiro: z.boolean().optional(),
      local: oneLine(1, 300).nullable().optional(),
      descricao: z.string().trim().max(SPOKEN_TEXT_MAX).nullable().optional(),
      lembrete_min: z.number().int().min(0).max(1440).nullable().optional(),
      projeto_id: z.uuid().nullable().optional(),
      tarefa_id: z.uuid().nullable().optional(),
    })
    .refine(atLeastOne(["evento_id"]), ONE),
  cancelar_evento: z.strictObject({ evento_id: z.uuid() }),
  // §11.3: the interactions body as is, plus the spoken caps on its free text (read back in full).
  registar_conversa: z.preprocess(
    (v) =>
      v !== null && typeof v === "object" && "occurred_at" in v
        ? {
            ...(v as Record<string, unknown>),
            occurred_at: asWallTime((v as Record<string, unknown>).occurred_at),
          }
        : v,
    logInteractionSchema.superRefine((v, ctx) => {
      const cap = (value: string | undefined, max: number, path: (string | number)[]) => {
        if (value !== undefined && value.length > max)
          ctx.addIssue({
            code: "custom",
            path,
            message: tr("Up to {max} characters by voice", { max }),
          });
      };
      cap(v.subject, 120, ["subject"]);
      cap(v.ai_summary.o_que_se_falou, 300, ["ai_summary", "o_que_se_falou"]);
      cap(v.ai_summary.decisoes, 200, ["ai_summary", "decisoes"]);
      cap(v.ai_summary.proximo_passo, 200, ["ai_summary", "proximo_passo"]);
      cap(v.next_step, 200, ["next_step"]);
    }),
  ),
  criar_seguimento: z.strictObject({
    conversa_id: z.uuid(),
    titulo: text(1, 200).optional(),
    prazo: wallInstant.nullable().optional(),
    prioridade: priority.optional(),
  }),
  // ADR-0027 A5: Atlas creates and edits people; never deletes, merges or archives.
  criar_contacto: z.strictObject({
    nome: contactNameSchema,
    cargo: text(1, 120).optional(),
    organizacao_id: z.uuid().optional(),
    organizacao: orgNameSchema.optional(),
    emails: z.array(emailSchema).max(10).optional(),
    telefones: z.array(text(1, 40)).max(10).optional(),
    nota: spoken().optional(),
    telefone_partilhado: z.boolean().optional(),
  }),
  editar_contacto: z
    .strictObject({
      contacto_id: z.uuid(),
      nome: contactNameSchema.optional(),
      cargo: text(1, 120).nullable().optional(),
      organizacao_id: z.uuid().nullable().optional(),
      organizacao: orgNameSchema.optional(),
      juntar_emails: z.array(emailSchema).max(10).optional(),
      tirar_emails: z.array(emailSchema).max(10).optional(),
      juntar_telefones: z.array(text(1, 40)).max(10).optional(),
      tirar_telefones: z.array(text(1, 40)).max(10).optional(),
      nota: spoken().optional(),
      telefone_partilhado: z.boolean().optional(),
    })
    .refine(atLeastOne(["contacto_id", "telefone_partilhado"]), ONE),

  // Decisions (gated, as the owner)
  decidir_aprovacao: z
    .strictObject({
      aprovacao_id: z.uuid(),
      decisao: z.enum(["approved", "rejected", "answered"]),
      resposta: spoken().optional(),
    })
    .refine((v) => v.decisao !== "answered" || v.resposta !== undefined, {
      message: tr("Reply required"),
      path: ["resposta"],
    }),
  decidir_pedido_correio: z
    .strictObject({
      pedido_id: z.uuid(),
      decisao: z.enum(["permitir", "recusar"]),
      minutos: z.number().int().min(1).max(120).optional(),
      ambito: z.enum(["headers", "content"]).optional(),
    })
    .refine(
      (v) => v.decisao === "permitir" || (v.minutos === undefined && v.ambito === undefined),
      {
        message: tr("minutos and ambito only with permitir"),
        path: ["minutos"],
      },
    ),
  decidir_comando_atlas: z.strictObject({
    handoff_id: z.uuid(),
    escolha: z.enum(["once", "deny"]),
  }),

  // Hand-offs
  // Ungated (ADR-0029 D4), so its free text is held tight (security review): `conta`
  // must name a known mail account (resolved on the server, refused otherwise); `de` is an
  // address/domain/name charset; `assunto` letters, digits, spaces and basic punctuation. They go to
  // Hermes only as a delimited JSON data block (handoffs.ts `mailRequest`).
  ler_correio: z.strictObject({
    conta: z
      .string()
      .trim()
      .regex(/^[\p{L}\p{N} ._@+&-]{1,60}$/u, tr("Invalid account"))
      .optional(),
    filtro: z
      .strictObject({
        de: z
          .string()
          .trim()
          .regex(/^[\p{L}\p{N} .@_+'-]{1,80}$/u, tr("Invalid sender"))
          .optional(),
        assunto: z
          .string()
          .trim()
          .regex(/^[\p{L}\p{N} .,:;!?'()/&+%#€-]{1,80}$/u, tr("Invalid subject"))
          .optional(),
        desde: z.iso.date().optional(),
        nao_lidas: z.boolean().optional(),
        limite: z.number().int().min(1).max(20).default(10),
      })
      .optional(),
    corpo: z.boolean().default(false),
    mensagem: z.number().int().min(1).max(4_294_967_295).optional(),
  }),
  perguntar_ao_atlas: z.strictObject({ pedido: spoken() }),
} as const;

export type ToolName = keyof typeof TOOL_SCHEMAS;
export type ToolArgs<N extends ToolName> = z.output<(typeof TOOL_SCHEMAS)[N]>;

export const TOOL_KINDS: Readonly<Record<ToolName, ToolKind>> = {
  resumo_do_dia: "read",
  agenda: "read",
  tarefas: "read",
  aprovacoes_pendentes: "read",
  procurar_projeto: "read",
  procurar_contacto: "read",
  criar_tarefa: "write",
  atualizar_tarefa: "write",
  mudar_estado: "write",
  adiar_tarefa: "write",
  comentar_tarefa: "write",
  resultado_da_tarefa: "write",
  delegar_tarefa: "write",
  nota_de_projeto: "write",
  criar_evento: "write",
  alterar_evento: "write",
  cancelar_evento: "write",
  registar_conversa: "write",
  criar_seguimento: "write",
  criar_contacto: "write",
  editar_contacto: "write",
  decidir_aprovacao: "decision",
  decidir_pedido_correio: "decision",
  decidir_comando_atlas: "decision",
  ler_correio: "mail",
  perguntar_ao_atlas: "ask",
};

export const TOOL_NAMES = Object.keys(TOOL_SCHEMAS) as ToolName[];

export function isToolName(name: string): name is ToolName {
  return Object.prototype.hasOwnProperty.call(TOOL_SCHEMAS, name);
}

export const isGated = (name: ToolName): boolean =>
  TOOL_KINDS[name] === "write" || TOOL_KINDS[name] === "decision" || TOOL_KINDS[name] === "ask";

/* ----------------------------------------------------------------------------------------------
 * Gemini function declarations (OpenAPI subset, the shape the token locks)
 * -------------------------------------------------------------------------------------------- */

type GSchema = Record<string, unknown>;
const S = (description?: string): GSchema => ({
  type: "STRING",
  ...(description ? { description } : {}),
});
const N = (description?: string): GSchema => ({
  type: "INTEGER",
  ...(description ? { description } : {}),
});
const B = (description?: string): GSchema => ({
  type: "BOOLEAN",
  ...(description ? { description } : {}),
});
const E = (values: readonly string[], description?: string): GSchema => ({
  type: "STRING",
  enum: [...values],
  ...(description ? { description } : {}),
});
const A = (items: GSchema, description?: string): GSchema => ({
  type: "ARRAY",
  items,
  ...(description ? { description } : {}),
});
/** A field where `null` clears the value (declared so the model can send it). */
const NUL = (schema: GSchema): GSchema => ({ ...schema, nullable: true });
const O = (properties: Record<string, GSchema>, required: string[] = []): GSchema => ({
  type: "OBJECT",
  properties,
  ...(required.length > 0 ? { required } : {}),
});

const CONFIRM = S(tr("Only on the 2nd call, after {owner} says yes."));
const ID = S("uuid");
const REF = S(tr("project slug or uuid"));
const WHEN = S(tr("{city} time, no time zone, e.g. 2026-12-12T10:30", { city: zoneCity() }));
const PRIO = E(["urgent", "high", "medium", "low"]);
const GATE = tr(
  " With confirmation: the 1st call without confirm_id returns the text to read; read it and wait for a yes.",
);

export interface FunctionDeclaration {
  readonly name: ToolName;
  readonly description: string;
  readonly parameters?: GSchema;
}

function gated(properties: Record<string, GSchema>, required: string[] = []): GSchema {
  return O({ ...properties, confirm_id: CONFIRM }, required);
}

export const TOOL_DECLARATIONS: readonly FunctionDeclaration[] = [
  {
    name: "resumo_do_dia",
    description: tr("Daily summary: pending, urgent, deadlines, calendar."),
  },
  {
    name: "agenda",
    description: tr("Calendar for one day (or several)."),
    parameters: O({ dia: S(tr("YYYY-MM-DD, omitted = today")), dias: N(tr("1 to 14")) }),
  },
  {
    name: "tarefas",
    description: tr("Lists tasks."),
    parameters: O({
      projeto: REF,
      prazo: E(["hoje", "48h", "semana"]),
      hitl: B(tr("only those waiting for {owner}")),
      limite: N(),
    }),
  },
  {
    name: "aprovacoes_pendentes",
    description: tr("Approvals and mail requests waiting for {owner}."),
    parameters: O({ limite: N() }),
  },
  {
    name: "procurar_projeto",
    description: tr("Finds a project by its spoken name."),
    parameters: O({ texto: S() }, ["texto"]),
  },
  {
    name: "procurar_contacto",
    description: tr("Finds a person (name, company, phone)."),
    parameters: O({ texto: S(), limite: N() }, ["texto"]),
  },
  {
    name: "criar_tarefa",
    description: tr("Creates a task.{GATE}", { GATE }),
    parameters: gated(
      {
        titulo: S(),
        descricao: S(),
        projeto: REF,
        prioridade: PRIO,
        prazo: WHEN,
        responsavel: S(tr("agent slug")),
      },
      ["titulo"],
    ),
  },
  {
    name: "atualizar_tarefa",
    description: tr("Changes fields of a task (null removes projeto/responsavel).{GATE}", { GATE }),
    parameters: gated(
      {
        tarefa_id: ID,
        titulo: S(),
        descricao: S(),
        projeto: NUL(REF),
        responsavel: NUL(S(tr("agent slug"))),
        prioridade: PRIO,
      },
      ["tarefa_id"],
    ),
  },
  {
    name: "mudar_estado",
    description: tr("Changes the status of a task.{GATE}", { GATE }),
    parameters: gated(
      {
        tarefa_id: ID,
        estado: E(["todo", "in_progress", "blocked", "review", "done", "cancelled"]),
      },
      ["tarefa_id", "estado"],
    ),
  },
  {
    name: "adiar_tarefa",
    description: tr("New deadline for a task (null removes it).{GATE}", { GATE }),
    parameters: gated({ tarefa_id: ID, prazo: NUL(WHEN) }, ["tarefa_id", "prazo"]),
  },
  {
    name: "comentar_tarefa",
    description: tr("Comment on a task.{GATE}", { GATE }),
    parameters: gated({ tarefa_id: ID, nota: S() }, ["tarefa_id", "nota"]),
  },
  {
    name: "resultado_da_tarefa",
    description: tr("Records the result of a task.{GATE}", { GATE }),
    parameters: gated({ tarefa_id: ID, resultado: S() }, ["tarefa_id", "resultado"]),
  },
  {
    name: "delegar_tarefa",
    description: tr("Hands a task to a fleet agent (starts an agent).{GATE}", { GATE }),
    parameters: gated({ tarefa_id: ID, agente: S("slug"), instrucoes: S() }, [
      "tarefa_id",
      "agente",
    ]),
  },
  {
    name: "nota_de_projeto",
    description: tr("Note on a project (fact, decision, meeting).{GATE}", { GATE }),
    parameters: gated(
      {
        projeto: REF,
        texto: S(),
        categoria: E(["note", "decision", "meeting", "idea", "issue"]),
      },
      ["projeto", "texto"],
    ),
  },
  {
    name: "criar_evento",
    description: tr("Schedules an event; sends an invite by email.{GATE}", { GATE }),
    parameters: gated(
      {
        titulo: S(),
        inicio: WHEN,
        fim: WHEN,
        dia_inteiro: B(),
        local: S(),
        descricao: S(),
        lembrete_min: N(),
        projeto_id: ID,
        tarefa_id: ID,
      },
      ["titulo", "inicio", "fim"],
    ),
  },
  {
    name: "alterar_evento",
    description: tr("Changes an event; may send an updated invite.{GATE}", { GATE }),
    parameters: gated(
      {
        evento_id: ID,
        titulo: S(),
        inicio: WHEN,
        fim: WHEN,
        dia_inteiro: B(),
        local: NUL(S()),
        descricao: NUL(S()),
        lembrete_min: NUL(N()),
        projeto_id: NUL(ID),
        tarefa_id: NUL(ID),
      },
      ["evento_id"],
    ),
  },
  {
    name: "cancelar_evento",
    description: tr("Cancels an event; sends a cancellation email to the guests.{GATE}", { GATE }),
    parameters: gated({ evento_id: ID }, ["evento_id"]),
  },
  {
    name: "registar_conversa",
    description: tr("Logs a call, meeting, message or visit that {owner} tells you about.{GATE}", {
      GATE,
    }),
    parameters: gated(
      {
        kind: E(["call", "meeting", "message", "visit"]),
        direction: E(["in", "out"], tr("calls and messages")),
        occurred_at: WHEN,
        duration_min: N(),
        subject: S(),
        ai_summary: O(
          {
            assunto: S(),
            o_que_se_falou: S(),
            decisoes: S(),
            proximo_passo: S(),
          },
          ["assunto", "o_que_se_falou"],
        ),
        next_step: S(),
        next_step_due: S(tr("YYYY-MM-DD")),
        contact_ids: A(ID),
        project: REF,
        follow_up: E(["none", "propose", "create"]),
      },
      ["kind", "ai_summary", "contact_ids"],
    ),
  },
  {
    name: "criar_seguimento",
    description: tr("Creates the follow-up task for a logged conversation.{GATE}", { GATE }),
    parameters: gated({ conversa_id: ID, titulo: S(), prazo: NUL(WHEN), prioridade: PRIO }, [
      "conversa_id",
    ]),
  },
  {
    name: "criar_contacto",
    description: tr("Adds a person to contacts.{GATE}", { GATE }),
    parameters: gated(
      {
        nome: S(),
        cargo: S(),
        organizacao_id: ID,
        organizacao: S(tr("company name")),
        emails: A(S()),
        telefones: A(S()),
        nota: S(),
        telefone_partilhado: B(tr("only if {owner} accepts another person's phone number")),
      },
      ["nome"],
    ),
  },
  {
    name: "editar_contacto",
    description: tr("Changes a person's details (never deletes).{GATE}", { GATE }),
    parameters: gated(
      {
        contacto_id: ID,
        nome: S(),
        cargo: NUL(S()),
        organizacao_id: NUL(ID),
        organizacao: S(),
        juntar_emails: A(S()),
        tirar_emails: A(S()),
        juntar_telefones: A(S()),
        tirar_telefones: A(S()),
        nota: S(),
        telefone_partilhado: B(),
      },
      ["contacto_id"],
    ),
  },
  {
    name: "decidir_aprovacao",
    description: tr("Decides a pending approval on {owner}'s behalf.{GATE}", { GATE }),
    parameters: gated(
      {
        aprovacao_id: ID,
        decisao: E(["approved", "rejected", "answered"]),
        resposta: S(tr("required with answered")),
      },
      ["aprovacao_id", "decisao"],
    ),
  },
  {
    name: "decidir_pedido_correio",
    description: tr("Decides an Atlas request to read mail.{GATE}", { GATE }),
    parameters: gated(
      {
        pedido_id: ID,
        decisao: E(["permitir", "recusar"]),
        minutos: N(tr("1 to 120, only with permitir")),
        ambito: E(["headers", "content"]),
      },
      ["pedido_id", "decisao"],
    ),
  },
  {
    name: "decidir_comando_atlas",
    description: tr("Answers a command that Atlas on the server wants to run.{GATE}", { GATE }),
    parameters: gated({ handoff_id: ID, escolha: E(["once", "deny"]) }, ["handoff_id", "escolha"]),
  },
  {
    name: "ler_correio",
    description: tr(
      "Reads mail, ONLY when {owner} asks. Sender and subject first; body only if they ask. Read the result in a single turn and stop. 'Go on' = a new call of this tool.",
    ),
    parameters: O({
      conta: S(tr("account name or id")),
      filtro: O({
        de: S(),
        assunto: S(),
        desde: S(tr("YYYY-MM-DD")),
        nao_lidas: B(),
        limite: N(),
      }),
      corpo: B(),
      mensagem: N(tr("UID from an earlier answer")),
    }),
  },
  {
    name: "perguntar_ao_atlas",
    description: tr(
      "Hands a request to Atlas on the server (what the other tools don't do; reply drafts).{GATE}",
      { GATE },
    ),
    parameters: gated({ pedido: S() }, ["pedido"]),
  },
];

// Keep `aiSummarySchema` referenced so a change to its keys breaks the declaration review above.
export const AI_SUMMARY_KEYS = Object.keys(aiSummarySchema.shape);
