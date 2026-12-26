"use server";

/**
 * Canvas regions (docs/01 §9.9): translucent background boxes that mark areas of the canvas
 * where projects live.
 *
 * The thinnest write module in `src/actions`, and deliberately so: a region references nothing,
 * so there is no membership to diff, no slug to derive, no storage object to sign and no
 * cascade to order. Four statements, each one a single `update`/`insert`/`delete` on one row.
 *
 * Everything still goes through the **cookie-backed** client (`./tags.ts`, `./boards.ts`), so
 * every write is subject to RLS as well as the `getAdminUser()` gate above it, and every
 * argument is parsed with Zod because it arrives from a client component.
 *
 * `updateRegion` and `updateRegionBounds` are split rather than one patch on purpose: the bounds
 * are written on every drag and resize (debounced in the UI) and carry no user intent, while the
 * rest are deliberate edits made in `RegionDialog`. One function would mean a drag could
 * accidentally carry a stale colour, and `revalidatePath` would fire on gestures that changed
 * nothing anyone can name.
 */
import { tr } from "@/i18n/canvas";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/common";
import { Constants } from "@/lib/db/types";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";
import type { ActionError, ActionErrorCode, ActionResult } from "./projects";
import { dbErrorMessage } from "@/lib/db/error-message";

export type CreateRegionResult =
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: ActionError };

const CANVAS_PATH = "/";

const UNAUTHORIZED = tr("Admin session required.");

type Failure = { readonly ok: false; readonly error: ActionError };

const fail = (code: ActionErrorCode, message: string, details?: unknown): Failure => ({
  ok: false,
  error: details === undefined ? { code, message } : { code, message, details },
});

/** The same flattening `./projects.ts` and `./boards.ts` use, so one toast renders any failure. */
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
/* schemas — every bound mirrors a check constraint in 20260916000023         */
/* -------------------------------------------------------------------------- */

/** `check (char_length(title) <= 80)`. Empty is legal: a region may simply be unnamed. */
const titleSchema = z.string().trim().max(80, tr("Title is too long."));

/**
 * `regions.colour` reuses the closed `tag_colour` enum for the third time (tags, boards, edges):
 * the palette is the brand palette (docs/03 §1) and a fourth copy would be a fourth place to
 * keep in step. Read from `Constants` so a value added to the enum breaks this file rather than
 * silently rendering as nothing.
 */
const colourSchema = z.enum(Constants.public.Enums.tag_colour);
export type RegionColour = z.infer<typeof colourSchema>;

/** `check (opacity >= 0.02 and opacity <= 0.6)`, and `numeric(3,2)` — two decimals, no more. */
const OPACITY_MIN = 0.02;
const OPACITY_MAX = 0.6;
const opacitySchema = z
  .number()
  .finite()
  .min(OPACITY_MIN, tr("Opacity is too low."))
  .max(OPACITY_MAX, tr("Opacity is too high."))
  // The column is `numeric(3,2)`; rounding here means the value the UI previews is exactly the
  // value the row stores, instead of Postgres quietly rounding a slider's 0.235 to 0.24.
  .transform((value) => Math.round(value * 100) / 100);

const COORDINATE_LIMIT = 1_000_000;
const coordinateSchema = z.number().finite().min(-COORDINATE_LIMIT).max(COORDINATE_LIMIT);

/** `check (width >= 120)` / `check (height >= 120)` — the `<NodeResizer>` minimum, in SQL. */
const REGION_MIN_SIDE = 120;
const REGION_MAX_SIDE = 100_000;
const sideSchema = z
  .number()
  .finite()
  .min(REGION_MIN_SIDE, tr("Region is too small."))
  .max(REGION_MAX_SIDE);

/**
 * Plain `int`, the column's type. "Trazer para a frente" / "enviar para trás" are increments, so
 * the range only has to be wide enough that a lifetime of clicking never reaches it.
 */
const zIndexSchema = z.number().int().min(-10_000).max(10_000);

const boundsSchema = z.object({
  x: coordinateSchema,
  y: coordinateSchema,
  width: sideSchema,
  height: sideSchema,
});

const createRegionSchema = boundsSchema.extend({
  title: titleSchema.default(""),
  colour: colourSchema.default("teal"),
});

const updateRegionSchema = z
  .object({
    id: uuidSchema,
    title: titleSchema.optional(),
    colour: colourSchema.optional(),
    opacity: opacitySchema.optional(),
    z_index: zIndexSchema.optional(),
  })
  .refine(
    (value) =>
      value.title !== undefined ||
      value.colour !== undefined ||
      value.opacity !== undefined ||
      value.z_index !== undefined,
    { message: tr("Nothing to update."), path: ["title"] },
  );

const updateBoundsSchema = z.object({ id: uuidSchema, bounds: boundsSchema });

export type CreateRegionInput = z.input<typeof createRegionSchema>;
export type UpdateRegionInput = {
  readonly title?: string;
  readonly colour?: RegionColour;
  readonly opacity?: number;
  readonly z_index?: number;
};
export type RegionBoundsInput = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

/* -------------------------------------------------------------------------- */
/* 1 — create                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Draw a region. `title` and `colour` are optional because the gesture is "put a box where I am
 * looking" — `NewRegionButton` creates the box at the viewport centre and then opens the dialog,
 * so a region exists before it is named.
 *
 * `opacity` and `z_index` are *not* accepted: a fresh region always starts at the column
 * defaults (0.12, 0) and is tuned afterwards in the dialog, which keeps "what does a new region
 * look like" a single answer that lives in the migration.
 */
export async function createRegion(input: CreateRegionInput): Promise<CreateRegionResult> {
  const admin = await getAdminUser();
  if (admin === null) return { ok: false, error: { code: "unauthorized", message: UNAUTHORIZED } };

  const parsed = createRegionSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "validation_failed",
        message: tr("Invalid region."),
        details: flatten(parsed.error),
      },
    };
  }

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("regions")
    .insert({
      title: parsed.data.title,
      colour: parsed.data.colour,
      x: parsed.data.x,
      y: parsed.data.y,
      width: parsed.data.width,
      height: parsed.data.height,
    })
    .select("id")
    .maybeSingle();

  if (error !== null)
    return { ok: false, error: { code: "internal_error", message: dbErrorMessage(error) } };
  if (data === null) {
    return {
      ok: false,
      error: { code: "internal_error", message: tr("Could not create the region.") },
    };
  }

  revalidatePath(CANVAS_PATH);
  return { ok: true, id: data.id };
}

/* -------------------------------------------------------------------------- */
/* 2 — edit                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Rename, recolour, re-tint or re-stack a region: everything `RegionDialog` edits, as a patch.
 * An absent field is left alone — the dialog previews one control at a time and must never send
 * back a value it did not touch.
 */
export async function updateRegion(id: string, patch: UpdateRegionInput): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = updateRegionSchema.safeParse({ id, ...patch });
  if (!parsed.success)
    return fail("validation_failed", tr("Invalid region."), flatten(parsed.error));

  const { title, colour, opacity, z_index } = parsed.data;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("regions")
    .update({
      ...(title === undefined ? {} : { title }),
      ...(colour === undefined ? {} : { colour }),
      ...(opacity === undefined ? {} : { opacity }),
      ...(z_index === undefined ? {} : { z_index }),
    })
    .eq("id", parsed.data.id)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Region not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/**
 * Persist a region's geometry after a drag or a resize — the region counterpart of
 * `updateProjectPosition` / `updateBoardPosition`, with the two sides as well as the two
 * coordinates.
 *
 * All four columns are written together even when only the position moved: React Flow reports a
 * resize as a position *and* a dimension change (a top-left drag moves the origin), so splitting
 * them would let a box be half-committed. The caller debounces (300 ms), so a drag across the
 * canvas is one statement, not sixty.
 */
export async function updateRegionBounds(
  id: string,
  bounds: RegionBoundsInput,
): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = updateBoundsSchema.safeParse({ id, bounds });
  if (!parsed.success)
    return fail("validation_failed", tr("Invalid region."), flatten(parsed.error));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("regions")
    .update({
      x: parsed.data.bounds.x,
      y: parsed.data.bounds.y,
      width: parsed.data.bounds.width,
      height: parsed.data.bounds.height,
    })
    .eq("id", parsed.data.id)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Region not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* 3 — delete                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Remove a region. Deliberately **not** behind a confirmation, unlike `deleteBoard`: a region
 * owns nothing, so deleting one destroys no data, and the canvas offers "Região removida ·
 * Anular" for six seconds, which is a better answer than a modal on every box.
 */
export async function deleteRegion(id: string): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid region."));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("regions")
    .delete()
    .eq("id", parsed.data)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Region not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}
