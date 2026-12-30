"use server";

/**
 * Project notes, admin side (docs/01 §9.10, docs/02 §5.1).
 *
 * Time-stamped notes on a project, typed or dictated, with categories and tags. The guest/agent
 * half lives in `src/lib/share/notes.ts`; this is the half the browser calls, and the two agree by
 * construction because they share the contract schemas in `src/lib/contracts/share.ts` and the same
 * `normaliseTags`.
 *
 * Same four-step shape as `./regions.ts` and `./boards.ts`:
 *   1. `getAdminUser()` — the gate; a failure is an envelope, never a throw;
 *   2. Zod over the client input, with every bound mirroring a check constraint in
 *      `20260916000024_project_notes.sql`;
 *   3. the **cookie-backed** client, so RLS has its say as well (docs/01 §5);
 *   4. `revalidatePath('/')` — the canvas is where a project's panel lives, so a note written here
 *      has to reach the server-rendered tree, not only the Realtime channel.
 *
 * Authorship is fixed, not passed: anything written through a Server Action is by definition the
 * admin (`author_kind = 'admin'`, `author_label = 'admin'`, `share_link_id = null`). A caller that
 * could name its own author would make the column meaningless.
 */
import { tr } from "@/i18n/work";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import {
  NOTE_BODY_MAX,
  noteCategorySchema,
  noteClientSourceSchema,
  noteTagsInputSchema,
} from "@/lib/contracts/share";
import { uuidSchema } from "@/lib/contracts/common";
import type { Tables } from "@/lib/db/types";
import { normaliseTags } from "@/lib/notes/tags";
import { createClient } from "@/lib/supabase/server";
import { getPerson } from "@/lib/supabase/session";

import type { ActionError, ActionErrorCode, ActionResult } from "./projects";
import { dbErrorMessage } from "@/lib/db/error-message";

export type ProjectNoteRow = Tables<"project_notes">;

export type CreateNoteResult =
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: ActionError };

export type ListNotesResult =
  | { readonly ok: true; readonly notes: readonly ProjectNoteRow[] }
  | { readonly ok: false; readonly error: ActionError };

const CANVAS_PATH = "/";
const UNAUTHORIZED = tr("Admin session required.");

type Failure = { readonly ok: false; readonly error: ActionError };

const fail = (code: ActionErrorCode, message: string, details?: unknown): Failure => ({
  ok: false,
  error: details === undefined ? { code, message } : { code, message, details },
});

/** The same flattening every other action uses, so one toast renders any failure. */
const flatten = (error: z.ZodError): { fieldErrors: Record<string, string[]> } => ({
  fieldErrors: error.issues.reduce<Record<string, string[]>>((acc, issue) => {
    const key = issue.path.length === 0 ? "_" : issue.path.join(".");
    const bucket = acc[key];
    if (bucket) bucket.push(issue.message);
    else acc[key] = [issue.message];
    return acc;
  }, {}),
});

/* -------------------------------------------------------------------------- */
/* schemas                                                                    */
/* -------------------------------------------------------------------------- */

/** `check (char_length(body_md) > 0 and char_length(body_md) <= 20000)`. */
const bodySchema = z
  .string()
  .trim()
  .min(1, tr("The note is empty."))
  .max(NOTE_BODY_MAX, tr("Note is too long."));

const createNoteSchema = z.object({
  project_id: uuidSchema,
  body_md: bodySchema,
  category: noteCategorySchema.default("note"),
  tags: noteTagsInputSchema.default([]),
  /**
   * `text` (typed) or `voice` (dictated). `api` is not accepted here on purpose: it means "an
   * agent posted this over HTTP", which a Server Action never is.
   */
  source: noteClientSourceSchema.default("text"),
  /** Filed under Money: read with that right, not with Documents (ADR-0032 D5). */
  is_money: z.boolean().default(false),
});

const updateNoteSchema = z
  .object({
    id: uuidSchema,
    body_md: bodySchema.optional(),
    category: noteCategorySchema.optional(),
    tags: noteTagsInputSchema.optional(),
    is_money: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.body_md !== undefined ||
      value.category !== undefined ||
      value.tags !== undefined ||
      value.is_money !== undefined,
    { message: tr("Nothing to update."), path: ["body_md"] },
  );

/** The panel's filters. `tag` is a single normalised tag, matched with `contains` on the GIN index. */
const listNotesSchema = z.object({
  project_id: uuidSchema,
  category: noteCategorySchema.optional(),
  tag: z.string().trim().min(1).max(64).optional(),
  is_money: z.boolean().optional(),
  limit: z.number().int().min(1).max(500).default(200),
});

export type CreateNoteInput = {
  readonly body_md: string;
  readonly category?: z.infer<typeof noteCategorySchema>;
  readonly tags?: readonly string[];
  readonly source?: z.infer<typeof noteClientSourceSchema>;
  readonly is_money?: boolean;
};

export type UpdateNoteInput = {
  readonly body_md?: string;
  readonly category?: z.infer<typeof noteCategorySchema>;
  readonly tags?: readonly string[];
  readonly is_money?: boolean;
};

export type ListNotesInput = {
  readonly is_money?: boolean;
  readonly category?: z.infer<typeof noteCategorySchema>;
  readonly tag?: string;
  readonly limit?: number;
};

/* -------------------------------------------------------------------------- */
/* 1 — create                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Write a note on a project. `source` says how the text was captured — `voice` when it came from
 * dictation — which is the only thing distinguishing the two inputs; the body
 * itself is markdown either way, so nothing downstream has to branch on it.
 */
export async function createNote(
  projectId: string,
  input: CreateNoteInput,
): Promise<CreateNoteResult> {
  const person = await getPerson();
  if (person === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = createNoteSchema.safeParse({ project_id: projectId, ...input });
  if (!parsed.success) return fail("validation_failed", tr("Invalid note."), flatten(parsed.error));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_notes")
    .insert({
      project_id: parsed.data.project_id,
      body_md: parsed.data.body_md,
      category: parsed.data.category,
      tags: normaliseTags(parsed.data.tags),
      source: parsed.data.source,
      ...(parsed.data.is_money ? { is_money: true } : {}),
      // Fixed, never taken from the caller — see the module header.
      author_kind: "admin",
      author_label: "admin",
    })
    .select("id")
    .maybeSingle();

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if (data === null) return fail("internal_error", tr("Could not create the note."));

  revalidatePath(CANVAS_PATH);
  return { ok: true, id: data.id };
}

/* -------------------------------------------------------------------------- */
/* 2 — edit                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Correct a note. A patch: an absent field is left alone, so the panel can save the body without
 * having to re-send tags it did not touch. `source` is **not** patchable — how a note was captured
 * is a fact about the past, and an edit in the browser does not turn a dictation into typing.
 */
export async function updateNote(id: string, patch: UpdateNoteInput): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = updateNoteSchema.safeParse({ id, ...patch });
  if (!parsed.success) return fail("validation_failed", tr("Invalid note."), flatten(parsed.error));

  const { body_md, category, tags, is_money } = parsed.data;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_notes")
    .update({
      ...(body_md === undefined ? {} : { body_md }),
      ...(category === undefined ? {} : { category }),
      ...(tags === undefined ? {} : { tags: normaliseTags(tags) }),
      ...(is_money === undefined ? {} : { is_money }),
    })
    .eq("id", parsed.data.id)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Note not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* 3 — delete                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Remove a note, whoever wrote it. The admin owns every note on their own projects, including the
 * ones an agent left through a share link — that is the whole point of the admin view.
 */
export async function deleteNote(id: string): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid note."));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_notes")
    .delete()
    .eq("id", parsed.data)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Note not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* 4 — read                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * One project's notes, newest first — the `(project_id, created_at desc)` index answers it whole.
 *
 * This is the *filtered* read the panel's category and tag chips use. The unfiltered first render
 * goes through `getProjectNotes` in `src/lib/data/loaders.ts`, which a Server Component can await
 * directly; both return the same rows in the same order.
 */
export async function listNotes(
  projectId: string,
  input: ListNotesInput = {},
): Promise<ListNotesResult> {
  const person = await getPerson();
  if (person === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = listNotesSchema.safeParse({ project_id: projectId, ...input });
  if (!parsed.success)
    return fail("validation_failed", tr("Invalid filter."), flatten(parsed.error));

  const supabase = await createClient();
  let query = supabase
    .from("project_notes")
    .select("*")
    .eq("project_id", parsed.data.project_id)
    .order("created_at", { ascending: false })
    .limit(parsed.data.limit);

  if (parsed.data.is_money !== undefined) query = query.eq("is_money", parsed.data.is_money);
  if (parsed.data.category !== undefined) query = query.eq("category", parsed.data.category);

  if (parsed.data.tag !== undefined) {
    // Normalised first: the stored tags are lowercase and trimmed, so `#Infra` has to become
    // `infra` here or the filter silently returns nothing. An input that normalises to nothing
    // (e.g. `"#"`) is treated as no filter at all rather than as an impossible one.
    const [tag] = normaliseTags([parsed.data.tag]);
    if (tag !== undefined) query = query.contains("tags", [tag]);
  }

  const { data, error } = await query;
  if (error !== null) return fail("internal_error", dbErrorMessage(error));

  return { ok: true, notes: data ?? [] };
}
