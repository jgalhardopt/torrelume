"use server";

/**
 * Tag CRUD and tag↔project assignment (ADR-0008 §2, docs/01 §9.3).
 *
 * Same four steps, in the same order, as `./projects.ts`:
 *   1. `getAdminUser()` — the authoritative gate (ADMIN_EMAIL **and** `profiles.role`);
 *   2. Zod — the arguments come from a client component, so they are untrusted;
 *   3. the cookie-backed Supabase client, so the write is still subject to RLS (docs/01 §9.6);
 *   4. `revalidatePath()` — the canvas and /settings re-render with fresh rows.
 *
 * The result envelope is re-used verbatim from `./projects.ts` so one toast can surface a
 * failed action from either module.
 *
 * `slug` is never taken from the client: it is derived from `name` here, retried with a
 * numeric suffix on collision (`tags.slug unique`), and it is what `?tag=<slug>` in the URL
 * refers to — a client-chosen slug would let the canvas filter and the master list filter drift
 * apart.
 */
import { tr } from "@/i18n/work";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/common";
import { Constants } from "@/lib/db/types";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";
import type { ActionError, ActionErrorCode, ActionResult } from "./projects";
import { dbErrorMessage } from "@/lib/db/error-message";

export type CreateTagResult =
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: ActionError };

const CANVAS_PATH = "/";
const SETTINGS_PATH = "/settings";

const UNAUTHORIZED = tr("Admin session required.");

/** Postgres unique-violation code, surfaced by PostgREST as `error.code`. */
const UNIQUE_VIOLATION = "23505";
const SLUG_ATTEMPTS = 6;

const fail = (code: ActionErrorCode, message: string, details?: unknown): ActionResult => ({
  ok: false,
  error: details === undefined ? { code, message } : { code, message, details },
});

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
/* schemas                                                                     */
/* -------------------------------------------------------------------------- */

/** docs/01 §9.3 — `check (char_length(name) between 1 and 40)`. */
const nameSchema = z.string().trim().min(1, tr("The tag name is required.")).max(40);

/**
 * The enum is closed to the brand palette (ADR-0008 §2); no free-form hex, ever.
 * Not exported: a `"use server"` module may only export async functions (types are erased, so
 * `TagColour` is fine). The list the UI offers lives in `src/components/tags/tag-colour.ts`.
 */
const tagColourSchema = z.enum(Constants.public.Enums.tag_colour);
export type TagColour = z.infer<typeof tagColourSchema>;

const COORDINATE_LIMIT = 1_000_000;
const coordinateSchema = z.number().finite().min(-COORDINATE_LIMIT).max(COORDINATE_LIMIT);

const createTagSchema = z.object({
  name: nameSchema,
  colour: tagColourSchema.default("teal"),
});

const updateTagSchema = z
  .object({
    id: uuidSchema,
    name: nameSchema.optional(),
    colour: tagColourSchema.optional(),
  })
  .refine((value) => value.name !== undefined || value.colour !== undefined, {
    message: tr("Nothing to update."),
    path: ["name"],
  });

const setProjectTagsSchema = z.object({
  projectId: uuidSchema,
  tagIds: z.array(uuidSchema).max(50),
});

const positionSchema = z.object({
  id: uuidSchema,
  position: z.object({ x: coordinateSchema, y: coordinateSchema }),
});

export type CreateTagInput = z.input<typeof createTagSchema>;
export type UpdateTagInput = { readonly name?: string; readonly colour?: TagColour };
export type TagPositionInput = { readonly x: number; readonly y: number };

/**
 * ASCII, lowercase, hyphenated — the exact shape of
 * `check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')` in docs/01 §9.3.
 */
function slugify(value: string): string {
  const base = value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return base.length === 0 ? "tag" : base;
}

const revalidate = (): void => {
  revalidatePath(CANVAS_PATH);
  revalidatePath(SETTINGS_PATH);
};

/* -------------------------------------------------------------------------- */
/* actions                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Create a tag. The name is unique case-insensitively (`tags_name_ci_idx`) and the slug is
 * unique outright, so a collision on either comes back as `23505`. A *slug* collision is
 * retried with a numeric suffix; the loop gives up after `SLUG_ATTEMPTS`, at which point the
 * name itself is almost certainly the duplicate and the user is told so.
 */
export async function createTag(input: CreateTagInput): Promise<CreateTagResult> {
  const admin = await getAdminUser();
  if (admin === null) return { ok: false, error: { code: "unauthorized", message: UNAUTHORIZED } };

  const parsed = createTagSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "validation_failed",
        message: tr("Invalid tag."),
        details: flatten(parsed.error),
      },
    };
  }

  const supabase = await createClient();
  const base = slugify(parsed.data.name);

  for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`;

    const { data, error } = await supabase
      .from("tags")
      .insert({ name: parsed.data.name, slug: candidate, colour: parsed.data.colour })
      .select("id")
      .maybeSingle();

    if (error === null) {
      if (data === null) {
        return {
          ok: false,
          error: { code: "internal_error", message: tr("Could not create the tag.") },
        };
      }
      revalidate();
      return { ok: true, id: data.id };
    }

    if (error.code !== UNIQUE_VIOLATION) {
      return { ok: false, error: { code: "internal_error", message: dbErrorMessage(error) } };
    }
    // Slug taken — retry with the next numeric suffix.
  }

  return {
    ok: false,
    error: { code: "validation_failed", message: tr("A tag with that name already exists.") },
  };
}

/**
 * Rename and/or recolour a tag. The slug is deliberately *not* rewritten on rename: it is the
 * public handle in `?tag=<slug>`, and silently changing it would break every link already sent.
 */
export async function updateTag(id: string, patch: UpdateTagInput): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = updateTagSchema.safeParse({ id, ...patch });
  if (!parsed.success) return fail("validation_failed", tr("Invalid tag."), flatten(parsed.error));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("tags")
    .update({
      ...(parsed.data.name === undefined ? {} : { name: parsed.data.name }),
      ...(parsed.data.colour === undefined ? {} : { colour: parsed.data.colour }),
    })
    .eq("id", parsed.data.id)
    .select("id");

  if (error !== null) {
    if (error.code === UNIQUE_VIOLATION) {
      return fail("validation_failed", tr("A tag with that name already exists."));
    }
    return fail("internal_error", dbErrorMessage(error));
  }
  if ((data ?? []).length === 0) return fail("not_found", tr("Tag not found."));

  revalidate();
  return { ok: true };
}

/** Delete a tag. `project_tags` cascades (docs/01 §9.3), so the links go with it. */
export async function deleteTag(id: string): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid tag."));

  const supabase = await createClient();
  const { data, error } = await supabase.from("tags").delete().eq("id", parsed.data).select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Tag not found."));

  revalidate();
  return { ok: true };
}

/**
 * Set the exact tag set of one project.
 *
 * A diff rather than "delete all, insert all": the picker sends the whole desired set on every
 * toggle, and wiping the rows first would make every other tag on the project blink off the
 * canvas over Realtime before coming back.
 */
export async function setProjectTags(
  projectId: string,
  tagIds: readonly string[],
): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = setProjectTagsSchema.safeParse({ projectId, tagIds: [...tagIds] });
  if (!parsed.success) {
    return fail("validation_failed", tr("Invalid tags."), flatten(parsed.error));
  }

  const wanted = new Set(parsed.data.tagIds);
  const supabase = await createClient();

  const { data: current, error: readError } = await supabase
    .from("project_tags")
    .select("tag_id")
    .eq("project_id", parsed.data.projectId);

  if (readError !== null) return fail("internal_error", dbErrorMessage(readError));

  const existing = new Set((current ?? []).map((row) => row.tag_id));
  const toInsert = [...wanted].filter((tagId) => !existing.has(tagId));
  const toDelete = [...existing].filter((tagId) => !wanted.has(tagId));

  if (toInsert.length > 0) {
    const { error } = await supabase
      .from("project_tags")
      .insert(toInsert.map((tagId) => ({ project_id: parsed.data.projectId, tag_id: tagId })));
    if (error !== null) return fail("internal_error", dbErrorMessage(error));
  }

  if (toDelete.length > 0) {
    const { error } = await supabase
      .from("project_tags")
      .delete()
      .eq("project_id", parsed.data.projectId)
      .in("tag_id", toDelete);
    if (error !== null) return fail("internal_error", dbErrorMessage(error));
  }

  if (toInsert.length > 0 || toDelete.length > 0) revalidate();
  return { ok: true };
}

/**
 * Persist a tag node's canvas position after a drag — the tag counterpart of
 * `updateProjectPosition`. `tags.position` is one `jsonb` column (docs/01 §9.3), so both
 * coordinates move together and a half-written position is impossible.
 */
export async function updateTagPosition(
  id: string,
  position: TagPositionInput,
): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = positionSchema.safeParse({ id, position });
  if (!parsed.success) {
    return fail("validation_failed", tr("Invalid position."), flatten(parsed.error));
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("tags")
    .update({ position: { x: parsed.data.position.x, y: parsed.data.position.y } })
    .eq("id", parsed.data.id)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Tag not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}
