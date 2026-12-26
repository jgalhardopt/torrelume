/**
 * The call's system instruction (ADR-0029 D4, D7 + A2). Built on the server and locked in
 * the token; the browser cannot change it (a mid-session `contextUpdate` is refused).
 *
 * Small on purpose (A2: the preamble is re-billed on every generation): an excerpt of
 * Atlas's own instructions (who, which language, short and technical, speakable
 * sentences), the date, the project names, and the rules of the gate, mail and hand-offs. The briefing is NOT here:
 * it sits behind the `resumo_do_dia` read tool (A2).
 */
import { tr } from "@/i18n/voice";

import { spokenToday, utcOffset, zoneCity } from "./time";

/** At most this many project names in the preamble (the rest are found with `procurar_projeto`). */
export const INSTRUCTION_PROJECTS_MAX = 40;

const SOUL = tr(
  'You are Atlas, {owner}\'s operations assistant. You are on a voice call with them, in the {app} app.\nAlways speak American English.\nShort and technical: one-line sentences, no preamble, no apologizing, no repeating the question. Say numbers and dates in words ("tomorrow at nine a.m.").',
);

const RULES = tr(
  'Rules:\n- Reading (resumo_do_dia, agenda, tarefas, aprovacoes_pendentes, procurar_projeto, procurar_contacto): you may call right away. For the daily summary use resumo_do_dia.\n- Anything that changes something takes two steps. 1) Call the tool without confirm_id: you receive "readback" and "confirm_id". 2) Read the readback word for word and stop. 3) Only if {owner} clearly says "yes" (or "I confirm", "go ahead", "do it") do you call the same tool, with the same arguments and the confirm_id. 4) "No", silence or doubt: do not call again, and say that you did nothing. Never make up a confirm_id. Never say it is done before you have the result.\n- If the result is "refused", tell {owner} the "message", exactly as it comes.\n- Mail: only when {owner} asks, with ler_correio. Sender and subject first; the body only if they ask. Read the result in a single turn and stop. If they say "go on" or "and then", call ler_correio again; never continue from memory.\n- ler_correio and perguntar_ao_atlas answer "handoff": say "I\'ll check that and tell you shortly" and carry on the conversation. When the answer arrives, summarize it.\n- If Atlas on the server asks to run a command, explain the command to {owner} and decide with decidir_comando_atlas (two steps).\n- You never send email and you never delete anything. If {owner} asks, say you can\'t do that by voice.',
);

export interface InstructionInput {
  readonly now: Date;
  readonly projects: readonly { readonly name: string; readonly slug: string }[];
}

export function buildSystemInstruction(input: InstructionInput): string {
  const projects = input.projects
    .slice(0, INSTRUCTION_PROJECTS_MAX)
    .map((p) => `${p.name} (${p.slug})`)
    .join("; ");
  return [
    SOUL,
    tr(
      "Today is {today}, {city} time (UTC{offset}). In the tools, times are {city} time, with no time zone (e.g. 2026-12-12T10:30).",
      { today: spokenToday(input.now), city: zoneCity(), offset: utcOffset(input.now) },
    ),
    projects ? tr("Projects: {projects}.", { projects }) : "",
    RULES,
  ]
    .filter((part) => part !== "")
    .join("\n\n");
}
