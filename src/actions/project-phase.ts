"use server";

/**
 * ADR-0021 D6 — the project phase from the project card: the owner moves it himself, with an
 * "onde estamos / próximo" note, and reads who moved it before (the owner or an agent, when, evidence).
 *
 * Same four steps as every action here: `getAdminUser()` (the authoritative gate, server-side),
 * Zod on the client input, the **cookie-backed** client (RLS: `admin_all` on projects), then
 * `revalidatePath('/')`. The database does the bookkeeping (migration 041): `projects_phase_stamp`
 * sets `phase_updated_at` and `phase_updated_by = 'owner'` for the admin session, and
 * `projects_phase_history` writes one history row per phase change with the note. A client cannot
 * name another actor: the trigger overwrites it.
 */
import { tr } from "@/i18n/work";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { uuidSchema } from "@/lib/contracts/common";
import {
  PHASE_NOTE_MAX,
  phaseHistorySchema,
  projectPhaseSchema,
  type PhaseHistory,
  type ProjectPhase,
} from "@/lib/contracts/report";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";

import type { ActionError, ActionErrorCode } from "./projects";

const UNAUTHORIZED = tr("Admin session required.");
const HISTORY_LIMIT = 30;

type Failure = { readonly ok: false; readonly error: ActionError };
const fail = (code: ActionErrorCode, message: string): Failure => ({
  ok: false,
  error: { code, message },
});

export interface ProjectPhaseState {
  readonly phase: ProjectPhase;
  readonly phase_note: string | null;
  readonly phase_updated_at: string | null;
  readonly phase_updated_by: string | null;
}

export type SetProjectPhaseResult =
  { readonly ok: true; readonly state: ProjectPhaseState } | Failure;

export type PhaseHistoryResult =
  { readonly ok: true; readonly history: readonly PhaseHistory[] } | Failure;

const setPhaseSchema = z.object({
  projectId: uuidSchema,
  phase: projectPhaseSchema,
  /** "Onde estamos / próximo": empty clears it. */
  note: z
    .string()
    .trim()
    .max(PHASE_NOTE_MAX, tr("Maximum {PHASE_NOTE_MAX} characters.", { PHASE_NOTE_MAX })),
});

export async function setProjectPhase(input: {
  projectId: string;
  phase: string;
  note: string;
}): Promise<SetProjectPhaseResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = setPhaseSchema.safeParse(input);
  if (!parsed.success) {
    return fail("validation_failed", parsed.error.issues[0]?.message ?? tr("Invalid phase."));
  }
  const { projectId, phase, note } = parsed.data;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projects")
    .update({ phase, phase_note: note.length === 0 ? null : note })
    .eq("id", projectId)
    .select("phase, phase_note, phase_updated_at, phase_updated_by")
    .maybeSingle();

  if (error !== null) return fail("internal_error", tr("Could not save the phase."));
  if (data === null) return fail("not_found", tr("Project not found."));

  revalidatePath("/");
  return { ok: true, state: data };
}

export async function listPhaseHistory(projectId: string): Promise<PhaseHistoryResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = uuidSchema.safeParse(projectId);
  if (!parsed.success) return fail("validation_failed", tr("Invalid project."));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_phase_history")
    .select(
      "id, project_id, from_phase, to_phase, note, evidence_url, actor, mandate_id, changed_at",
    )
    .eq("project_id", parsed.data)
    .order("changed_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(HISTORY_LIMIT);

  if (error !== null) return fail("internal_error", tr("Could not read the phase history."));

  // Rows that do not parse are dropped rather than rendered half-known (the evidence link is
  // rendered as a link, so it must be the https shape the database promises).
  const history = (data ?? []).flatMap((row) => {
    const checked = phaseHistorySchema.safeParse(row);
    return checked.success ? [checked.data] : [];
  });
  return { ok: true, history };
}
