/**
 * ADR-0027 D5 — the brief summary's fixed four-part shape: assunto · o que se falou · decisões ·
 * próximo passo. Atlas sends it (`POST /api/agent/interactions`) and the app reuses it
 * for a summary made from an iPhone call transcript, so it lives here, shared by both.
 */
import { tr } from "@/i18n/crm";
import { z } from "zod";

const trimmed = (min: number, max: number) => z.string().trim().min(min).max(max);

export const AI_ASSUNTO_MAX = 200;
export const AI_FALOU_MAX = 2000;
export const AI_DECISOES_MAX = 800;
export const AI_PROXIMO_MAX = 500;

/** Structured, so the stored text always has the fixed shape whoever wrote the parts. */
export const aiSummarySchema = z
  .object({
    assunto: trimmed(1, AI_ASSUNTO_MAX),
    o_que_se_falou: trimmed(1, AI_FALOU_MAX),
    decisoes: trimmed(1, AI_DECISOES_MAX).optional(),
    proximo_passo: trimmed(1, AI_PROXIMO_MAX).optional(),
  })
  .strict();
export type AiSummary = z.infer<typeof aiSummarySchema>;

/** The fixed shape of `ai_summary_md`, one line per part, "—" for a part with nothing to say. */
export function renderAiSummary(summary: AiSummary, nextStep?: string): string {
  const flat = (text: string) => text.replace(/\s*\n\s*/g, " ").trim();
  return [
    tr("Subject: {assunto}", { assunto: flat(summary.assunto) }),
    tr("Discussed: {o_que_se_falou}", { o_que_se_falou: flat(summary.o_que_se_falou) }),
    tr("Decisions: {value}", { value: summary.decisoes ? flat(summary.decisoes) : "—" }),
    tr("Next step: {value}", {
      value: summary.proximo_passo ? flat(summary.proximo_passo) : nextStep ? flat(nextStep) : "—",
    }),
  ].join("\n");
}
