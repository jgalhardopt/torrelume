"use server";

/**
 * Boards: title cards that group projects on the canvas (docs/01 §9.7, ADR-0008
 * addendum). A board has a title and an image but no content of its own, and any number of
 * projects can belong to it.
 *
 * A board is a tag with a title card, an image and group semantics, so this module is
 * deliberately `./tags.ts` and `./covers.ts` side by side:
 *
 * - CRUD, membership and position use the **cookie-backed** client, so the write is still
 *   subject to RLS (docs/01 §9.7) — the shape of `./tags.ts`;
 * - the image trio (`createBoardImageUploadUrls` → browser upload → `commitBoardImage`) uses
 *   the **service-role** client, because minting a signed upload URL is a `storage.objects`
 *   write the browser must not be able to perform — the shape of `./covers.ts`.
 *
 * Every function starts with `getAdminUser()`; that gate is the authorisation, not defence in
 * depth. Arguments come from client components, so they are all parsed with Zod, and no
 * function trusts a storage path the client made up (`isBoardImagePath`).
 *
 * `slug` is never taken from the client: it is derived from `title`, retried with a numeric
 * suffix on collision, and it is what `?board=<slug>` refers to in both the canvas group focus
 * and the master-list filter. A client-chosen slug would let the two drift apart.
 */
import { tr } from "@/i18n/canvas";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { EDGE_LABEL_MAX, edgeStyleSchema, type EdgeStyle } from "@/components/canvas/edge-style";
import { uuidSchema } from "@/lib/contracts/common";
import { Constants, type Json } from "@/lib/db/types";
import { COVERS_BUCKET, extensionForType } from "@/lib/media/paths";
import type { SignedUploadTarget } from "@/lib/media/upload";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { getAdminUser } from "@/lib/supabase/session";
import type { ActionError, ActionErrorCode, ActionResult } from "./projects";
import { dbErrorMessage, storageErrorMessage } from "@/lib/db/error-message";
import { browserStorageUrl } from "@/lib/demo/storage-url";

export type CreateBoardResult =
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: ActionError };

const CANVAS_PATH = "/";
const SETTINGS_PATH = "/settings";

const UNAUTHORIZED = tr("Admin session required.");

/** Postgres unique-violation code, surfaced by PostgREST as `error.code`. */
const UNIQUE_VIOLATION = "23505";
/** Postgres foreign-key-violation code: a board or a project that is no longer there. */
const FOREIGN_KEY_VIOLATION = "23503";
const SLUG_ATTEMPTS = 6;

/** One hour, the same window `signedCoverUrl` / `signedAttachmentUrl` promise their callers. */
const SIGNED_URL_TTL_SECONDS = 60 * 60;

type Failure = { readonly ok: false; readonly error: ActionError };

const fail = (code: ActionErrorCode, message: string, details?: unknown): Failure => ({
  ok: false,
  error: details === undefined ? { code, message } : { code, message, details },
});

/** Same flattening `./projects.ts` uses, so one toast renders either module's failure. */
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
/* storage paths                                                              */
/* -------------------------------------------------------------------------- */

/**
 * `boards/<id>/image.<ext>` and `boards/<id>/image.thumb.<ext>` in the *existing* private
 * `project-covers` bucket.
 *
 * Deliberately local rather than added to `src/lib/media/paths.ts`: a board image is the same
 * bucket and the same deterministic "one object per owner, upsert on replace" rule as a cover,
 * and this module is the only place that builds them. A `"use server"` file may only export
 * async functions, so they stay module-private.
 */
const safeExtension = (ext: string): string => {
  const cleaned = ext.toLowerCase().trim();
  return /^[a-z0-9]{1,5}$/.test(cleaned) ? cleaned : "bin";
};

type BoardImagePaths = {
  readonly dir: string;
  readonly path: string;
  readonly thumbPath: string;
};

function boardImagePaths(boardId: string, ext = "webp", thumbExt = "webp"): BoardImagePaths {
  const dir = `boards/${boardId}`;
  return {
    dir,
    path: `${dir}/image.${safeExtension(ext)}`,
    thumbPath: `${dir}/image.thumb.${safeExtension(thumbExt)}`,
  };
}

/** `true` when `path` is one of the two objects `boardImagePaths(boardId)` can produce. */
const isBoardImagePath = (boardId: string, path: string): boolean =>
  new RegExp(`^boards/${boardId}/image(\\.thumb)?\\.[a-z0-9]{1,5}$`).test(path);

/* -------------------------------------------------------------------------- */
/* schemas                                                                    */
/* -------------------------------------------------------------------------- */

/** docs/01 §9.7 — `check (char_length(title) between 1 and 80)`. */
const titleSchema = z.string().trim().min(1, tr("The board title is required.")).max(80);

/**
 * `boards.colour` reuses the closed `tag_colour` enum (ADR-0008 addendum): the palette is the
 * brand palette (docs/03 §1) and a second enum with the same four values would be two places to
 * keep in step. Not exported — a `"use server"` module may only export async functions, and the
 * list the UI offers lives in `src/components/tags/tag-colour.ts`.
 */
const boardColourSchema = z.enum(Constants.public.Enums.tag_colour);
export type BoardColour = z.infer<typeof boardColourSchema>;

const COORDINATE_LIMIT = 1_000_000;
const coordinateSchema = z.number().finite().min(-COORDINATE_LIMIT).max(COORDINATE_LIMIT);
const pointSchema = z.object({ x: coordinateSchema, y: coordinateSchema });

const createBoardSchema = z.object({
  title: titleSchema,
  colour: boardColourSchema.default("teal"),
  /** Omitted = "never placed": the canvas then uses the centroid of the board's members. */
  position: pointSchema.optional(),
});

const updateBoardSchema = z
  .object({
    id: uuidSchema,
    title: titleSchema.optional(),
    colour: boardColourSchema.optional(),
  })
  .refine((value) => value.title !== undefined || value.colour !== undefined, {
    message: tr("Nothing to update."),
    path: ["title"],
  });

const setBoardProjectsSchema = z.object({
  boardId: uuidSchema,
  projectIds: z.array(uuidSchema).max(200),
});

const setProjectBoardsSchema = z.object({
  projectId: uuidSchema,
  boardIds: z.array(uuidSchema).max(50),
});

/** One membership, the unit the canvas drag gesture creates and cuts. */
const membershipSchema = z.object({ boardId: uuidSchema, projectId: uuidSchema });

/**
 * The board spoke's editable half. Same two fields, same vocabulary and the same
 * "absent leaves it alone / null clears it" rule as `project_edges` (`./projects.ts`): the owner
 * edits both kinds of line in one panel, so they must not disagree about what an edit means.
 * No `kind`, because a membership has exactly one meaning.
 */
const boardLinkPatchSchema = z
  .object({
    label: z
      .union([z.string().trim().max(EDGE_LABEL_MAX, tr("Text is too long.")), z.null()])
      .optional(),
    style: edgeStyleSchema.optional(),
  })
  .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
    message: tr("Nothing to update."),
  });

const updateBoardLinkSchema = membershipSchema.extend({ patch: boardLinkPatchSchema });

const positionSchema = z.object({ id: uuidSchema, position: pointSchema });

/* -------------------------------------------------------------------------- */
/* Per-node paint (docs/01 §9.11)                                             */
/* -------------------------------------------------------------------------- */

/**
 * `check (node_width  is null or (node_width  >= 160 and node_width  <= 800))`
 * `check (node_height is null or (node_height >= 100 and node_height <= 600))`
 *
 * The same floors and ceilings `<NodeResizer>` enforces in the browser
 * (`BOARD_NODE_MIN_WIDTH` … in `src/components/canvas/graph-to-flow.ts`). Repeated rather than
 * imported because every export of a `"use server"` module has to be an async function, so this
 * file cannot publish a constant and the canvas cannot import one from it.
 *
 * Whole pixels, for the reason `projects.ts` gives: a corner drag reports fractions, and a
 * fractional override would never compare equal to the row on the way back.
 */
const NODE_WIDTH_MIN = 160;
const NODE_WIDTH_MAX = 800;
const NODE_HEIGHT_MIN = 100;
const NODE_HEIGHT_MAX = 600;

const nodeWidthSchema = z
  .number()
  .finite()
  .min(NODE_WIDTH_MIN, tr("Board is too narrow."))
  .max(NODE_WIDTH_MAX, tr("Board is too wide."))
  .transform((value) => Math.round(value));

const nodeHeightSchema = z
  .number()
  .finite()
  .min(NODE_HEIGHT_MIN, tr("Board is too short."))
  .max(NODE_HEIGHT_MAX, tr("Board is too tall."))
  .transform((value) => Math.round(value));

/** `check (image_opacity >= 0.10 and image_opacity <= 1.00)` on a `numeric(3,2)` column. */
const IMAGE_OPACITY_MIN = 0.1;
const IMAGE_OPACITY_MAX = 1;

const imageOpacitySchema = z
  .number()
  .finite()
  .min(IMAGE_OPACITY_MIN, tr("Opacity is too low."))
  .max(IMAGE_OPACITY_MAX, tr("Opacity is too high."))
  .transform((value) => Math.round(value * 100) / 100);

/** `check (status in ('active', 'paused'))` — a board has no archived state to reach. */
const boardStatusSchema = z.enum(["active", "paused"]);

const updateNodeStyleSchema = z
  .object({
    id: uuidSchema,
    // Nullable *and* optional: absent leaves the side alone, `null` drops the override and the
    // card goes back to the 240×140 default.
    node_width: nodeWidthSchema.nullable().optional(),
    node_height: nodeHeightSchema.nullable().optional(),
    image_opacity: imageOpacitySchema.optional(),
    status: boardStatusSchema.optional(),
  })
  .refine(
    (value) =>
      value.node_width !== undefined ||
      value.node_height !== undefined ||
      value.image_opacity !== undefined ||
      value.status !== undefined,
    { message: tr("Nothing to update."), path: ["node_width"] },
  );

export type CreateBoardInput = z.input<typeof createBoardSchema>;
export type UpdateBoardInput = { readonly title?: string; readonly colour?: BoardColour };
export type BoardPositionInput = { readonly x: number; readonly y: number };
export type BoardNodeStyleInput = {
  /** `null` on either side drops the override; the card returns to 240×140. */
  readonly node_width?: number | null;
  readonly node_height?: number | null;
  readonly image_opacity?: number;
  readonly status?: "active" | "paused";
};

/**
 * ASCII, lowercase, hyphenated — the exact shape of
 * `check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')` in docs/01 §9.7.
 */
function slugify(value: string): string {
  const base = value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return base.length === 0 ? "board" : base;
}

const revalidate = (): void => {
  revalidatePath(CANVAS_PATH);
  revalidatePath(SETTINGS_PATH);
};

/* -------------------------------------------------------------------------- */
/* 1 — CRUD                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Create a board. The slug is unique case-insensitively (`boards_slug_ci_idx`), so a collision
 * comes back as `23505` and is retried with a numeric suffix; after `SLUG_ATTEMPTS` the title
 * itself is almost certainly a duplicate and the user is told so.
 */
export async function createBoard(input: CreateBoardInput): Promise<CreateBoardResult> {
  const admin = await getAdminUser();
  if (admin === null) return { ok: false, error: { code: "unauthorized", message: UNAUTHORIZED } };

  const parsed = createBoardSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "validation_failed",
        message: tr("Invalid board."),
        details: flatten(parsed.error),
      },
    };
  }

  const supabase = await createClient();
  const base = slugify(parsed.data.title);
  const position =
    parsed.data.position === undefined
      ? null
      : { x: parsed.data.position.x, y: parsed.data.position.y };

  for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt += 1) {
    const candidate = attempt === 0 ? base : `${base}-${attempt + 1}`;

    const { data, error } = await supabase
      .from("boards")
      .insert({
        title: parsed.data.title,
        slug: candidate,
        colour: parsed.data.colour,
        position,
      })
      .select("id")
      .maybeSingle();

    if (error === null) {
      if (data === null) {
        return {
          ok: false,
          error: { code: "internal_error", message: tr("Could not create the board.") },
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
    error: { code: "validation_failed", message: tr("A board with that title already exists.") },
  };
}

/**
 * Rename and/or recolour a board. The slug is deliberately *not* rewritten on rename: it is the
 * public handle in `?board=<slug>`, and silently changing it would break every link already sent
 * — the same rule `updateTag` follows.
 */
export async function updateBoard(id: string, patch: UpdateBoardInput): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = updateBoardSchema.safeParse({ id, ...patch });
  if (!parsed.success)
    return fail("validation_failed", tr("Invalid board."), flatten(parsed.error));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("boards")
    .update({
      ...(parsed.data.title === undefined ? {} : { title: parsed.data.title }),
      ...(parsed.data.colour === undefined ? {} : { colour: parsed.data.colour }),
    })
    .eq("id", parsed.data.id)
    .select("id");

  if (error !== null) {
    if (error.code === UNIQUE_VIOLATION) {
      return fail("validation_failed", tr("A board with that title already exists."));
    }
    return fail("internal_error", dbErrorMessage(error));
  }
  if ((data ?? []).length === 0) return fail("not_found", tr("Board not found."));

  revalidate();
  return { ok: true };
}

/**
 * Delete a board. `board_projects` cascades (docs/01 §9.7), so the memberships go with it, and
 * the image objects are removed first: bytes before the row, the order ADR-0008 argues for in
 * the archive purge. A failed row delete then simply leaves a board with no image, never bytes
 * nobody points at.
 */
export async function deleteBoard(id: string): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = uuidSchema.safeParse(id);
  if (!parsed.success) return fail("validation_failed", tr("Invalid board."));

  const supabase = await createClient();

  const { data: board, error: lookupError } = await supabase
    .from("boards")
    .select("image_path, image_thumb_path")
    .eq("id", parsed.data)
    .maybeSingle();

  if (lookupError !== null) return fail("internal_error", dbErrorMessage(lookupError));
  if (board === null) return fail("not_found", tr("Board not found."));

  const objects = [board.image_path, board.image_thumb_path].filter(
    (path): path is string => typeof path === "string" && path.length > 0,
  );

  if (objects.length > 0) {
    // Storage writes are service-role only; the row read above already went through RLS.
    const { error: removeError } = await createServiceClient()
      .storage.from(COVERS_BUCKET)
      .remove(objects);
    if (removeError !== null) return fail("internal_error", storageErrorMessage(removeError));
  }

  const { data, error } = await supabase.from("boards").delete().eq("id", parsed.data).select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Board not found."));

  revalidate();
  return { ok: true };
}

/**
 * Persist a board node's canvas position after a drag — the board counterpart of
 * `updateProjectPosition` / `updateTagPosition`. `boards.position` is one `jsonb` column, so
 * both coordinates move together and a half-written position is impossible.
 */
export async function updateBoardPosition(
  id: string,
  position: BoardPositionInput,
): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = positionSchema.safeParse({ id, position });
  if (!parsed.success)
    return fail("validation_failed", tr("Invalid position."), flatten(parsed.error));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("boards")
    .update({ position: { x: parsed.data.position.x, y: parsed.data.position.y } })
    .eq("id", parsed.data.id)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Board not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/**
 * The per-node paint decisions on a board card, as one patch: the manual width/height
 * override, the image opacity and active/paused (docs/01 §9.11). The board counterpart of
 * `updateProjectNodeStyle`, and split from `updateBoardPosition` for the same reason: a corner
 * drag writes geometry on every settle, a panel writes intent.
 *
 * Only the canvas is revalidated (not `/settings`, which `revalidate()` also touches): none of
 * these three columns is rendered by the settings manager.
 */
export async function updateBoardNodeStyle(
  id: string,
  patch: BoardNodeStyleInput,
): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = updateNodeStyleSchema.safeParse({ id, ...patch });
  if (!parsed.success) {
    return fail("validation_failed", tr("Invalid node style."), flatten(parsed.error));
  }

  const { node_width, node_height, image_opacity, status } = parsed.data;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("boards")
    .update({
      ...(node_width === undefined ? {} : { node_width }),
      ...(node_height === undefined ? {} : { node_height }),
      ...(image_opacity === undefined ? {} : { image_opacity }),
      ...(status === undefined ? {} : { status }),
    })
    .eq("id", parsed.data.id)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Board not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* 2 — membership                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Set the exact member set of one board (the dialog's checkbox list).
 *
 * A diff rather than "delete all, insert all": the dialog sends the whole desired set on every
 * toggle, and wiping the rows first would make every other member blink off the canvas over
 * Realtime before coming back — the same argument `setProjectTags` makes.
 */
export async function setBoardProjects(
  boardId: string,
  projectIds: readonly string[],
): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = setBoardProjectsSchema.safeParse({ boardId, projectIds: [...projectIds] });
  if (!parsed.success)
    return fail("validation_failed", tr("Invalid projects."), flatten(parsed.error));

  const wanted = new Set(parsed.data.projectIds);
  const supabase = await createClient();

  const { data: current, error: readError } = await supabase
    .from("board_projects")
    .select("project_id")
    .eq("board_id", parsed.data.boardId);

  if (readError !== null) return fail("internal_error", dbErrorMessage(readError));

  const existing = new Set((current ?? []).map((row) => row.project_id));
  const toInsert = [...wanted].filter((projectId) => !existing.has(projectId));
  const toDelete = [...existing].filter((projectId) => !wanted.has(projectId));

  if (toInsert.length > 0) {
    const { error } = await supabase
      .from("board_projects")
      .insert(
        toInsert.map((projectId) => ({ board_id: parsed.data.boardId, project_id: projectId })),
      );
    if (error !== null) return fail("internal_error", dbErrorMessage(error));
  }

  if (toDelete.length > 0) {
    const { error } = await supabase
      .from("board_projects")
      .delete()
      .eq("board_id", parsed.data.boardId)
      .in("project_id", toDelete);
    if (error !== null) return fail("internal_error", dbErrorMessage(error));
  }

  if (toInsert.length > 0 || toDelete.length > 0) revalidate();
  return { ok: true };
}

/**
 * Add **one** project to a board: the write behind dragging a wire from a board card to
 * a cloud on the canvas.
 *
 * Additive rather than a `setBoardProjects` call with the whole set, because the gesture is
 * additive: the canvas knows the one link the user just drew, and sending the entire membership
 * back would make a concurrent change from the dialog (or another session) lose rows it never
 * meant to touch.
 *
 * Idempotent on purpose. The canvas already refuses a duplicate with a notice, but two drops in
 * flight at once, or a retry after a dropped response, must not surface a unique-violation the
 * user cannot act on: `board_projects`' primary key is the pair, so `23505` *is* success.
 */
export async function addProjectToBoard(boardId: string, projectId: string): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = membershipSchema.safeParse({ boardId, projectId });
  if (!parsed.success)
    return fail("validation_failed", tr("Invalid connection."), flatten(parsed.error));

  const supabase = await createClient();
  const { error } = await supabase
    .from("board_projects")
    .insert({ board_id: parsed.data.boardId, project_id: parsed.data.projectId });

  if (error !== null) {
    // Already a member — the state the caller asked for, so not a failure.
    if (error.code === UNIQUE_VIOLATION) return { ok: true };
    // A board or a project that is not there any more; the canvas is simply stale.
    if (error.code === FOREIGN_KEY_VIOLATION)
      return fail("not_found", tr("Board or project not found."));
    return fail("internal_error", dbErrorMessage(error));
  }

  revalidate();
  return { ok: true };
}

/**
 * Remove one project from a board: the write behind selecting the dashed edge and
 * pressing Delete. Reversible in one drag, so it is deliberately *not* behind a confirmation.
 *
 * Idempotent for the same reason `addProjectToBoard` is: a membership Realtime has already taken
 * away is a no-op, not a `not_found` the user would have to think about.
 */
export async function removeProjectFromBoard(
  boardId: string,
  projectId: string,
): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = membershipSchema.safeParse({ boardId, projectId });
  if (!parsed.success)
    return fail("validation_failed", tr("Invalid connection."), flatten(parsed.error));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("board_projects")
    .delete()
    .eq("board_id", parsed.data.boardId)
    .eq("project_id", parsed.data.projectId)
    .select("project_id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  // Nothing removed: the link was already gone. Nothing changed, so nothing to revalidate.
  if ((data ?? []).length === 0) return { ok: true };

  revalidate();
  return { ok: true };
}

/**
 * Edit one board→project spoke: its text and its appearance.
 *
 * The mirror of `updateEdge` in `./projects.ts`, addressed by the composite pair rather than an
 * id, because `board_projects` has no surrogate key (docs/01 §9.7) — which is also why the canvas
 * spells the edge id as `board-edge:<boardId>:<projectId>` and can hand both halves straight back.
 *
 * Unlike `addProjectToBoard` / `removeProjectFromBoard`, a missing row is **not** treated as
 * success: those two are idempotent statements of a desired state, while this one edits a line
 * the user is looking at, and silently doing nothing would look like the edit was saved.
 */
export async function updateBoardLink(
  boardId: string,
  projectId: string,
  patch: { readonly label?: string | null; readonly style?: EdgeStyle },
): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = updateBoardLinkSchema.safeParse({ boardId, projectId, patch });
  if (!parsed.success)
    return fail("validation_failed", tr("Invalid connection."), flatten(parsed.error));

  const { label, style } = parsed.data.patch;
  const values: { label?: string | null; style?: Json } = {};
  // Empty or whitespace-only text is stored as null, the single representation of "no text".
  if (label !== undefined) values.label = label === null || label.length === 0 ? null : label;
  if (style !== undefined) values.style = style as Json;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("board_projects")
    .update(values)
    .eq("board_id", parsed.data.boardId)
    .eq("project_id", parsed.data.projectId)
    .select("project_id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Connection not found."));

  revalidate();
  return { ok: true };
}

/**
 * The same membership table from the other side: the exact set of boards one project belongs to
 * (the slide-over's `BoardPicker`). Diffed for the same reason.
 */
export async function setProjectBoards(
  projectId: string,
  boardIds: readonly string[],
): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsed = setProjectBoardsSchema.safeParse({ projectId, boardIds: [...boardIds] });
  if (!parsed.success)
    return fail("validation_failed", tr("Invalid boards."), flatten(parsed.error));

  const wanted = new Set(parsed.data.boardIds);
  const supabase = await createClient();

  const { data: current, error: readError } = await supabase
    .from("board_projects")
    .select("board_id")
    .eq("project_id", parsed.data.projectId);

  if (readError !== null) return fail("internal_error", dbErrorMessage(readError));

  const existing = new Set((current ?? []).map((row) => row.board_id));
  const toInsert = [...wanted].filter((boardId) => !existing.has(boardId));
  const toDelete = [...existing].filter((boardId) => !wanted.has(boardId));

  if (toInsert.length > 0) {
    const { error } = await supabase
      .from("board_projects")
      .insert(
        toInsert.map((boardId) => ({ board_id: boardId, project_id: parsed.data.projectId })),
      );
    if (error !== null) return fail("internal_error", dbErrorMessage(error));
  }

  if (toDelete.length > 0) {
    const { error } = await supabase
      .from("board_projects")
      .delete()
      .eq("project_id", parsed.data.projectId)
      .in("board_id", toDelete);
    if (error !== null) return fail("internal_error", dbErrorMessage(error));
  }

  if (toInsert.length > 0 || toDelete.length > 0) revalidate();
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* 3 — the image: sign → upload → commit                                      */
/* -------------------------------------------------------------------------- */

const imageTypeSchema = z
  .string()
  .regex(/^image\/[a-z0-9.+-]+$/, tr("Invalid image type."))
  .default("image/webp");

const uploadTypesSchema = z
  .object({ full: imageTypeSchema, thumb: imageTypeSchema })
  .default({ full: "image/webp", thumb: "image/webp" });

/** What `makeVariants` actually produced; WebP unless the browser could not encode it. */
export type BoardImageUploadTypes = z.input<typeof uploadTypesSchema>;

export type BoardImageUploadTargets = {
  readonly full: SignedUploadTarget;
  readonly thumb: SignedUploadTarget;
};

export type CreateBoardImageUploadUrlsResult =
  | { readonly ok: true; readonly targets: BoardImageUploadTargets }
  | { readonly ok: false; readonly error: ActionError };

/**
 * Two one-shot signed upload URLs for one board's image and thumb.
 *
 * `upsert: true` because the paths are deterministic: replacing an image overwrites the same two
 * objects instead of accumulating orphans nobody will ever delete.
 */
export async function createBoardImageUploadUrls(
  boardId: string,
  types?: BoardImageUploadTypes,
): Promise<CreateBoardImageUploadUrlsResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(boardId);
  if (!parsedId.success) return fail("validation_failed", tr("Invalid board."));

  const parsedTypes = uploadTypesSchema.safeParse(types);
  if (!parsedTypes.success) {
    return fail("validation_failed", tr("Invalid image type."), flatten(parsedTypes.error));
  }

  const supabase = createServiceClient();

  // The service role bypasses RLS, so an unknown id would happily mint a token and leave bytes
  // in the bucket with no row pointing at them. One cheap lookup closes that.
  const { data: board, error: lookupError } = await supabase
    .from("boards")
    .select("id")
    .eq("id", parsedId.data)
    .maybeSingle();

  if (lookupError !== null) return fail("internal_error", dbErrorMessage(lookupError));
  if (board === null) return fail("not_found", tr("Board not found."));

  const paths = boardImagePaths(
    parsedId.data,
    extensionForType(parsedTypes.data.full),
    extensionForType(parsedTypes.data.thumb),
  );

  const storage = supabase.storage.from(COVERS_BUCKET);
  const [full, thumb] = await Promise.all([
    storage.createSignedUploadUrl(paths.path, { upsert: true }),
    storage.createSignedUploadUrl(paths.thumbPath, { upsert: true }),
  ]);

  if (full.error !== null) return fail("internal_error", storageErrorMessage(full.error));
  if (thumb.error !== null) return fail("internal_error", storageErrorMessage(thumb.error));

  return {
    ok: true,
    targets: {
      full: {
        bucket: COVERS_BUCKET,
        path: paths.path,
        token: full.data.token,
        signedUrl: full.data.signedUrl,
      },
      thumb: {
        bucket: COVERS_BUCKET,
        path: paths.thumbPath,
        token: thumb.data.token,
        signedUrl: thumb.data.signedUrl,
      },
    },
  };
}

/**
 * `width`/`height` are validated but not stored (docs/01 §9.7 gives `boards` two `text` columns
 * and no dimension columns, exactly like `projects`). They are still required: a caller that
 * cannot say how big the image it just encoded is has not run the pipeline.
 */
const commitSchema = z.object({
  path: z.string().min(1).max(512),
  thumbPath: z.string().min(1).max(512),
  width: z.number().int().positive().max(20_000),
  height: z.number().int().positive().max(20_000),
});

export type CommitBoardImageInput = z.input<typeof commitSchema>;

/**
 * `thumbUrl` is the freshly signed thumb, so the dialog can paint the image it just uploaded
 * without a second round trip. `null` only when signing failed — the row is committed either way.
 */
export type CommitBoardImageResult =
  | { readonly ok: true; readonly thumbUrl: string | null }
  | { readonly ok: false; readonly error: ActionError };

export async function commitBoardImage(
  boardId: string,
  input: CommitBoardImageInput,
): Promise<CommitBoardImageResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(boardId);
  if (!parsedId.success) return fail("validation_failed", tr("Invalid board."));

  const parsed = commitSchema.safeParse(input);
  if (!parsed.success)
    return fail("validation_failed", tr("Invalid image."), flatten(parsed.error));

  // The client sends the paths back, so they are untrusted: without this an admin session could
  // be tricked into pointing a board's image at any object in the bucket.
  if (
    !isBoardImagePath(parsedId.data, parsed.data.path) ||
    !isBoardImagePath(parsedId.data, parsed.data.thumbPath)
  ) {
    return fail("validation_failed", tr("Invalid image path."));
  }

  const supabase = createServiceClient();
  const storage = supabase.storage.from(COVERS_BUCKET);

  // One listing covers both objects: they share a prefix by construction.
  const { dir } = boardImagePaths(parsedId.data);
  const { data: objects, error: listError } = await storage.list(dir, { limit: 100 });
  if (listError !== null) return fail("internal_error", storageErrorMessage(listError));

  const present = new Set((objects ?? []).map((object) => `${dir}/${object.name}`));
  if (!present.has(parsed.data.path) || !present.has(parsed.data.thumbPath)) {
    return fail("not_found", tr("The image did not reach storage."));
  }

  const { data, error } = await supabase
    .from("boards")
    .update({ image_path: parsed.data.path, image_thumb_path: parsed.data.thumbPath })
    .eq("id", parsedId.data)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Board not found."));

  const thumbUrl = await signBoardThumb(supabase, parsed.data.thumbPath);

  revalidate();
  return { ok: true, thumbUrl };
}

/**
 * Drop the image: bytes first, then the columns — if the delete succeeds and the update fails,
 * the next attempt deletes nothing and still clears the row; the reverse order would leave bytes
 * nobody points at.
 */
export async function removeBoardImage(boardId: string): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(boardId);
  if (!parsedId.success) return fail("validation_failed", tr("Invalid board."));

  const supabase = createServiceClient();

  const { data: board, error: lookupError } = await supabase
    .from("boards")
    .select("image_path, image_thumb_path")
    .eq("id", parsedId.data)
    .maybeSingle();

  if (lookupError !== null) return fail("internal_error", dbErrorMessage(lookupError));
  if (board === null) return fail("not_found", tr("Board not found."));

  const objects = [board.image_path, board.image_thumb_path].filter(
    (path): path is string => typeof path === "string" && path.length > 0,
  );

  if (objects.length > 0) {
    const { error: removeError } = await supabase.storage.from(COVERS_BUCKET).remove(objects);
    if (removeError !== null) return fail("internal_error", storageErrorMessage(removeError));
  }

  const { data, error } = await supabase
    .from("boards")
    .update({ image_path: null, image_thumb_path: null })
    .eq("id", parsedId.data)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Board not found."));

  revalidate();
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* 4 — signed reads                                                           */
/* -------------------------------------------------------------------------- */

type ServiceClient = ReturnType<typeof createServiceClient>;

/**
 * Sign one board image for reading, or answer `null`.
 *
 * Non-throwing on purpose: a board image is decoration, so a storage hiccup must degrade to "no
 * preview", never fail the mutation that already committed.
 */
async function signBoardThumb(
  supabase: ServiceClient,
  path: string | null,
): Promise<string | null> {
  if (path === null || path.length === 0) return null;
  const { data, error } = await supabase.storage
    .from(COVERS_BUCKET)
    .createSignedUrl(path, SIGNED_URL_TTL_SECONDS);
  if (error !== null) return null;
  return data === null ? null : browserStorageUrl(data.signedUrl);
}

export type SignedBoardImageUrlResult =
  | { readonly ok: true; readonly thumbUrl: string | null }
  | { readonly ok: false; readonly error: ActionError };

/**
 * A one-hour signed URL for a board's image thumb, for the dialog's initial render.
 *
 * The canvas does not use this — it would be one request per board. `src/lib/data/loaders.ts`
 * signs every board image *and* every project cover in one batch and ships the maps with the
 * snapshot; this is the single-row case, the mirror of `signedCoverUrl`.
 */
export async function signedBoardImageUrl(boardId: string): Promise<SignedBoardImageUrlResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(boardId);
  if (!parsedId.success) return fail("validation_failed", tr("Invalid board."));

  const supabase = createServiceClient();

  const { data: board, error: lookupError } = await supabase
    .from("boards")
    .select("image_thumb_path")
    .eq("id", parsedId.data)
    .maybeSingle();

  if (lookupError !== null) return fail("internal_error", dbErrorMessage(lookupError));
  if (board === null) return fail("not_found", tr("Board not found."));

  return { ok: true, thumbUrl: await signBoardThumb(supabase, board.image_thumb_path) };
}
