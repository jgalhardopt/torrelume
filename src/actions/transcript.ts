"use server";

/**
 * ADR-0027 A4 — "Colar transcrição" on a person's page: an iPhone call transcript
 * (pasted from Notes, or a .txt) becomes a logged call with its brief summary.
 *
 * 1. `summariseCallTranscript` asks the model the owner chose (Definições › Modelos) for the four parts
 *    (D5). It answers `no_llm` when no model has a key: the owner writes the parts himself. The text
 *    goes to that model's provider (outside the server); the form says so before the owner presses.
 * 2. `logTranscriptCall` writes the call: `source = 'transcript'`, `created_by = 'owner'`; the parts
 *    in `ai_summary_md` when the model wrote them, in `summary_md` when the owner did (D5: his words are
 *    his column). The transcript is not kept unless the owner ticks "guardar a transcrição"; then it is
 *    one `interaction_transcripts` row (admin only, migration 120).
 * 3. `getCallTranscript` reads a kept transcript back, on demand.
 *
 * The house shape: the admin gate, Zod, the cookie client (RLS). Nothing here logs the transcript
 * or the summary; `src/lib/crm/transcript.ts` logs the provider, the size and an error kind.
 */
import { tr } from "@/i18n/crm";
import { renderAiSummary } from "@/lib/crm/ai-summary";
import { fail, firstMessage, flatten, UNAUTHORIZED, type Failure } from "@/lib/crm/action-kit";
import {
  transcriptCallSchema,
  transcriptTextSchema,
  type TranscriptCallInput,
} from "@/lib/crm/schema";
import { summariseTranscript } from "@/lib/crm/transcript";
import { uuidSchema } from "@/lib/contracts/common";
import { dbErrorMessage } from "@/lib/db/error-message";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser, getPerson } from "@/lib/supabase/session";

import type { AiSummary } from "@/lib/crm/ai-summary";

export type SummariseTranscriptResult =
  | { readonly ok: true; readonly summary: AiSummary; readonly model: string }
  | { readonly ok: false; readonly reason: "no_llm" | "failed"; readonly message: string }
  | Failure;

export type LogTranscriptResult =
  { readonly ok: true; readonly id: string; readonly warning?: string } | Failure;

export type GetTranscriptResult = { readonly ok: true; readonly text: string } | Failure;

/** The four parts from the transcript, or why there are none. */
export async function summariseCallTranscript(input: {
  text: string;
  person?: string;
}): Promise<SummariseTranscriptResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = transcriptTextSchema.safeParse(input?.text);
  if (!parsed.success) {
    return fail("validation_failed", firstMessage(parsed.error, tr("Invalid transcript.")));
  }
  const person = typeof input.person === "string" ? input.person.slice(0, 120) : undefined;
  try {
    const result = await summariseTranscript(parsed.data, {
      ...(person ? { context: { person } } : {}),
    });
    if (result.ok) return { ok: true, summary: result.summary, model: result.model };
    return {
      ok: false,
      reason: result.reason,
      message:
        result.reason === "no_llm"
          ? tr("No model is set up (Settings › Models). Write the four parts yourself.")
          : tr("The model could not summarize. Write the four parts yourself, or try again."),
    };
  } catch {
    return {
      ok: false,
      reason: "failed",
      message: tr("The model could not summarize. Write the four parts yourself, or try again."),
    };
  }
}

/** Log the call (and keep its transcript only when the owner ticked it). */
export async function logTranscriptCall(input: TranscriptCallInput): Promise<LogTranscriptResult> {
  if ((await getAdminUser()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = transcriptCallSchema.safeParse(input);
  if (!parsed.success) {
    return fail(
      "validation_failed",
      firstMessage(parsed.error, tr("Invalid record.")),
      flatten(parsed.error),
    );
  }
  const value = parsed.data;
  const text = renderAiSummary(value.summary);
  const supabase = await createClient();

  const inserted = await supabase
    .from("interactions")
    .insert({
      kind: "call",
      direction: value.direction,
      occurred_at: value.occurred_at,
      duration_min: value.duration_min ?? null,
      outcome: "connected",
      subject: value.summary.assunto,
      // D5: the model's words in its column, the owner's in his.
      ai_summary_md: value.summary_by === "ai" ? text : null,
      summary_md: value.summary_by === "owner" ? text : null,
      next_step: value.summary.proximo_passo ?? null,
      next_step_due: value.next_step_due ?? null,
      project_id: value.project_id,
      source: "transcript",
      created_by: "owner",
    })
    .select("id")
    .maybeSingle();
  if (inserted.error !== null) return fail("internal_error", dbErrorMessage(inserted.error));
  if (inserted.data === null) return fail("internal_error", tr("Could not log it. Try again."));
  const id = inserted.data.id;

  const people = await supabase
    .from("interaction_contacts")
    .insert(value.contact_ids.map((contact_id) => ({ interaction_id: id, contact_id })));
  if (people.error !== null) {
    await supabase.from("interactions").delete().eq("id", id);
    return fail("internal_error", dbErrorMessage(people.error));
  }

  if (value.keep_transcript && value.transcript !== undefined) {
    const kept = await supabase
      .from("interaction_transcripts")
      .insert({ interaction_id: id, body_md: value.transcript });
    if (kept.error !== null) {
      return { ok: true, id, warning: tr("Logged, but the transcript was not saved.") };
    }
  }
  return { ok: true, id };
}

/** A kept transcript, for "Ver transcrição". */
export async function getCallTranscript(interactionId: string): Promise<GetTranscriptResult> {
  if ((await getPerson()) === null) return fail("unauthorized", UNAUTHORIZED);
  const parsed = uuidSchema.safeParse(interactionId);
  if (!parsed.success) return fail("validation_failed", tr("Invalid record."));
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("interaction_transcripts")
    .select("body_md")
    .eq("interaction_id", parsed.data)
    .maybeSingle();
  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if (data === null) return fail("not_found", tr("Transcript not saved."));
  return { ok: true, text: data.body_md };
}
