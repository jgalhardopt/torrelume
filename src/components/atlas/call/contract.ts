/**
 * What the call view needs of the Atlas call contract (docs/02 §11, ADR-0029 + A1 + A2).
 *
 * The shapes and the fixed sentences come from the server's client-safe
 * `@/lib/voice/call-contract`, so the browser and the routes cannot drift. This module
 * adds only what is the browser's own: the Live socket URL, batch sizes, the relay's refusal
 * builder and the tool chips. Nothing here is a secret; the browser only ever holds the
 * ephemeral Gemini token.
 */
import { tr } from "@/i18n/atlas";
import {
  CALL_BEACON_BODY_MAX,
  CALL_ERROR_MESSAGES,
  CALL_MODEL,
  END_REASONS,
  TOOL_REFUSALS,
  type CallErrorCode,
  type ToolRefusal,
  type ToolResponse,
} from "@/lib/voice/call-contract";

export {
  CALL_ERROR_MESSAGES,
  TURN_TEXT_MAX,
  type CallEnd,
  type CallErrorCode,
  type CallHandoff,
  type CallLimits,
  type CallSummary,
  type CallToken,
  type HandoffStatus,
  type ToolRefusal,
  type ToolRequest,
  type ToolResponse,
  type Turn,
} from "@/lib/voice/call-contract";

/** The Live API socket. The token locks the whole setup (A2), so the URL is fixed. */
export const LIVE_SOCKET_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";

export const LIVE_MODEL = CALL_MODEL;

/** §11.2's table: what the model hears for a refusal (the relay's own ones included). */
export const TOOL_REFUSAL_MESSAGES: Readonly<Record<ToolRefusal, string>> = TOOL_REFUSALS;

export function refusal(
  tool: string,
  code: ToolRefusal,
  fcId?: string,
): Extract<ToolResponse, { outcome: "refused" }> {
  return {
    tool,
    ...(fcId === undefined ? {} : { fc_id: fcId }),
    outcome: "refused",
    code,
    message: TOOL_REFUSAL_MESSAGES[code],
  };
}

export const TRANSCRIPT_BATCH_MAX = 200;
export const END_TURNS_MAX = 50;
export const END_HANDOFFS_MAX = 50;
/** `transcript` and `end` must fit a `sendBeacon` (§11: ≤ 60 KB). */
export const BEACON_BYTES_MAX = CALL_BEACON_BODY_MAX;

export type EndReason = (typeof END_REASONS)[number];

export function isCallErrorCode(value: unknown): value is CallErrorCode {
  return typeof value === "string" && value in CALL_ERROR_MESSAGES;
}

/** Tools whose first call is a read-back (§11.3: writes, decisions, `perguntar_ao_atlas`). */
export const DECISION_TOOLS: ReadonlySet<string> = new Set([
  "decidir_aprovacao",
  "decidir_pedido_correio",
  "decidir_comando_atlas",
]);

/** The chip a tool shows while it runs ("A ver a agenda…"). */
const TOOL_CHIPS: Readonly<Record<string, string>> = {
  resumo_do_dia: tr("Checking today's summary…"),
  agenda: tr("Checking the calendar…"),
  tarefas: tr("Checking tasks…"),
  aprovacoes_pendentes: tr("Checking approvals…"),
  procurar_projeto: tr("Finding the project…"),
  procurar_contacto: tr("Finding the contact…"),
  criar_tarefa: tr("Creating the task…"),
  atualizar_tarefa: tr("Updating the task…"),
  mudar_estado: tr("Changing the status…"),
  adiar_tarefa: tr("Postponing the task…"),
  comentar_tarefa: tr("Commenting on the task…"),
  resultado_da_tarefa: tr("Saving the result…"),
  delegar_tarefa: tr("Delegating the task…"),
  nota_de_projeto: tr("Saving the note…"),
  criar_evento: tr("Creating the event…"),
  alterar_evento: tr("Changing the event…"),
  cancelar_evento: tr("Canceling the event…"),
  registar_conversa: tr("Logging the conversation…"),
  criar_seguimento: tr("Creating the follow-up…"),
  decidir_aprovacao: tr("Deciding the approval…"),
  decidir_pedido_correio: tr("Deciding the mail request…"),
  decidir_comando_atlas: tr("Replying to Atlas…"),
  ler_correio: tr("Checking mail…"),
  perguntar_ao_atlas: tr("Asking Atlas…"),
};

export function toolChipLabel(tool: string, phase: "run" | "readback" = "run"): string {
  if (phase === "readback") return tr("Preparing the confirmation…");
  return TOOL_CHIPS[tool] ?? tr("Using a tool…");
}

/** Tools that answer their first call with a read-back (§11.3), for the chip's wording only. */
export const GATED_TOOLS: ReadonlySet<string> = new Set([
  "criar_tarefa",
  "atualizar_tarefa",
  "mudar_estado",
  "adiar_tarefa",
  "comentar_tarefa",
  "resultado_da_tarefa",
  "delegar_tarefa",
  "nota_de_projeto",
  "criar_evento",
  "alterar_evento",
  "cancelar_evento",
  "registar_conversa",
  "criar_seguimento",
  "perguntar_ao_atlas",
  ...DECISION_TOOLS,
]);
