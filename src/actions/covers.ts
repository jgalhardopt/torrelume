"use server";

/**
 * Project cover images (ADR-0008 §1, docs/01 §9.2).
 *
 * Same four steps as `./projects.ts` (admin gate → Zod → Supabase → `revalidatePath`), with one
 * deliberate difference: these use the **service-role** client rather than the cookie-backed one.
 * Minting a signed upload URL is a `storage.objects` write, and the browser must not be able to
 * perform it directly — the token this returns is scoped to one exact path, for one upload. The
 * `getAdminUser()` gate is therefore the authorisation here, not defence in depth, which is why
 * every function starts with it and no function trusts a path the client made up
 * (`isCoverPath`).
 *
 * The three calls form one sequence:
 *
 *   createCoverUploadUrls → (browser uploads both blobs) → commitProjectCover
 *
 * Nothing is written to `projects` until the bytes are in the bucket, and `commitProjectCover`
 * re-checks that they are: a crashed upload leaves the row pointing at the *old* cover, never at
 * a 404.
 *
 * Reads are signed here too (`signedCoverUrl`, and the `thumbUrl` `commitProjectCover` hands
 * back). `project-covers` went private again in `20260916000020_covers_private.sql`, so there is
 * no URL a browser can derive from a path — exactly the rule `signedAttachmentUrl` follows for
 * `task-media`.
 */
import { tr } from "@/i18n/canvas";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/common";
import { COVERS_BUCKET, coverPaths, extensionForType, isCoverPath } from "@/lib/media/paths";
import type { SignedUploadTarget } from "@/lib/media/upload";
import { createServiceClient } from "@/lib/supabase/service";
import { getAdminUser } from "@/lib/supabase/session";
import type { ActionError, ActionErrorCode, ActionResult } from "./projects";
import { dbErrorMessage, storageErrorMessage } from "@/lib/db/error-message";
import { browserStorageUrl } from "@/lib/demo/storage-url";

const CANVAS_PATH = "/";

const UNAUTHORIZED = tr("Admin session required.");

/** One hour, the same window `signedAttachmentUrl` promises its callers. */
const SIGNED_URL_TTL_SECONDS = 60 * 60;

type ServiceClient = ReturnType<typeof createServiceClient>;

/**
 * Sign one cover object for reading, or answer `null`.
 *
 * Non-throwing on purpose: a cover is decoration, so a storage hiccup must degrade to "no
 * preview", never fail the mutation that already committed.
 */
async function signCoverThumb(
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

/**
 * The failure half every result type in this module shares, so one `fail()` serves
 * `ActionResult`, `CommitProjectCoverResult` and `SignedCoverUrlResult` alike.
 */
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
/* 1 — mint the upload URLs                                                    */
/* -------------------------------------------------------------------------- */

const imageTypeSchema = z
  .string()
  .regex(/^image\/[a-z0-9.+-]+$/, tr("Invalid image type."))
  .default("image/webp");

const uploadTypesSchema = z
  .object({ full: imageTypeSchema, thumb: imageTypeSchema })
  .default({ full: "image/webp", thumb: "image/webp" });

/** What `makeVariants` actually produced; WebP unless the browser could not encode it. */
export type CoverUploadTypes = z.input<typeof uploadTypesSchema>;

export type CoverUploadTargets = {
  readonly full: SignedUploadTarget;
  readonly thumb: SignedUploadTarget;
};

export type CreateCoverUploadUrlsResult =
  | { readonly ok: true; readonly targets: CoverUploadTargets }
  | { readonly ok: false; readonly error: ActionError };

const refuse = (code: ActionErrorCode, message: string, details?: unknown) =>
  ({
    ok: false,
    error: details === undefined ? { code, message } : { code, message, details },
  }) satisfies CreateCoverUploadUrlsResult;

/**
 * Two one-shot signed upload URLs for one project's cover and thumb.
 *
 * `upsert: true` because the paths are deterministic (`coverPaths`): replacing a cover
 * overwrites the same two objects instead of accumulating orphans nobody will ever delete.
 */
export async function createCoverUploadUrls(
  projectId: string,
  types?: CoverUploadTypes,
): Promise<CreateCoverUploadUrlsResult> {
  const admin = await getAdminUser();
  if (admin === null) return refuse("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(projectId);
  if (!parsedId.success) return refuse("validation_failed", tr("Invalid project."));

  const parsedTypes = uploadTypesSchema.safeParse(types);
  if (!parsedTypes.success) {
    return refuse("validation_failed", tr("Invalid image type."), flatten(parsedTypes.error));
  }

  const supabase = createServiceClient();

  // The service role bypasses RLS, so an unknown id would happily mint a token and leave bytes
  // in the bucket with no row pointing at them. One cheap lookup closes that.
  const { data: project, error: lookupError } = await supabase
    .from("projects")
    .select("id")
    .eq("id", parsedId.data)
    .maybeSingle();

  if (lookupError !== null) return refuse("internal_error", dbErrorMessage(lookupError));
  if (project === null) return refuse("not_found", tr("Project not found."));

  const paths = coverPaths(
    parsedId.data,
    extensionForType(parsedTypes.data.full),
    extensionForType(parsedTypes.data.thumb),
  );

  const storage = supabase.storage.from(COVERS_BUCKET);
  const [full, thumb] = await Promise.all([
    storage.createSignedUploadUrl(paths.path, { upsert: true }),
    storage.createSignedUploadUrl(paths.thumbPath, { upsert: true }),
  ]);

  if (full.error !== null) return refuse("internal_error", storageErrorMessage(full.error));
  if (thumb.error !== null) return refuse("internal_error", storageErrorMessage(thumb.error));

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

/* -------------------------------------------------------------------------- */
/* 2 — commit                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * `width`/`height` are validated but not stored: docs/01 §9.2 gives `projects` two `text`
 * columns and no dimension columns (unlike `task_attachments`, which has both). They are still
 * required, because a caller that cannot say how big the image it just encoded is has not run
 * the pipeline, and that is worth catching before the row is updated.
 */
const commitSchema = z.object({
  path: z.string().min(1).max(512),
  thumbPath: z.string().min(1).max(512),
  width: z.number().int().positive().max(20_000),
  height: z.number().int().positive().max(20_000),
});

export type CommitProjectCoverInput = z.input<typeof commitSchema>;

/**
 * `thumbUrl` is the freshly signed thumb, so the slide-over can paint the cover it just uploaded
 * without a second round trip. `null` only when signing failed — the row is committed either way.
 */
export type CommitProjectCoverResult =
  | { readonly ok: true; readonly thumbUrl: string | null }
  | { readonly ok: false; readonly error: ActionError };

export async function commitProjectCover(
  projectId: string,
  input: CommitProjectCoverInput,
): Promise<CommitProjectCoverResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(projectId);
  if (!parsedId.success) return fail("validation_failed", tr("Invalid project."));

  const parsed = commitSchema.safeParse(input);
  if (!parsed.success)
    return fail("validation_failed", tr("Invalid cover."), flatten(parsed.error));

  // The client sends the paths back, so they are untrusted: without this an admin session could
  // be tricked into pointing a project's cover at any object in the bucket.
  if (
    !isCoverPath(parsedId.data, parsed.data.path) ||
    !isCoverPath(parsedId.data, parsed.data.thumbPath)
  ) {
    return fail("validation_failed", tr("Invalid cover path."));
  }

  const supabase = createServiceClient();
  const storage = supabase.storage.from(COVERS_BUCKET);

  // One listing covers both objects: they share a prefix by construction (`coverPaths.dir`).
  const { dir } = coverPaths(parsedId.data);
  const { data: objects, error: listError } = await storage.list(dir, { limit: 100 });
  if (listError !== null) return fail("internal_error", storageErrorMessage(listError));

  const present = new Set((objects ?? []).map((object) => `${dir}/${object.name}`));
  if (!present.has(parsed.data.path) || !present.has(parsed.data.thumbPath)) {
    return fail("not_found", tr("The image did not reach storage."));
  }

  const { data, error } = await supabase
    .from("projects")
    .update({ cover_path: parsed.data.path, cover_thumb_path: parsed.data.thumbPath })
    .eq("id", parsedId.data)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Project not found."));

  // Signed after the row is written, not before: the URL is only worth handing back once the
  // project actually points at this object. `revalidatePath` re-signs the canvas map;
  // `CoverUpload` uses this one for the preview it paints immediately.
  const thumbUrl = await signCoverThumb(supabase, parsed.data.thumbPath);

  revalidatePath(CANVAS_PATH);
  return { ok: true, thumbUrl };
}

/* -------------------------------------------------------------------------- */
/* 3 — remove                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Drop the cover: bytes first, then the columns. That order is the one ADR-0008 argues for in
 * the archive purge — if the delete succeeds and the update fails, the next attempt deletes
 * nothing and still clears the row; the reverse order would leave bytes nobody points at.
 */
export async function removeProjectCover(projectId: string): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(projectId);
  if (!parsedId.success) return fail("validation_failed", tr("Invalid project."));

  const supabase = createServiceClient();

  const { data: project, error: lookupError } = await supabase
    .from("projects")
    .select("cover_path, cover_thumb_path")
    .eq("id", parsedId.data)
    .maybeSingle();

  if (lookupError !== null) return fail("internal_error", dbErrorMessage(lookupError));
  if (project === null) return fail("not_found", tr("Project not found."));

  const objects = [project.cover_path, project.cover_thumb_path].filter(
    (path): path is string => typeof path === "string" && path.length > 0,
  );

  if (objects.length > 0) {
    const { error: removeError } = await supabase.storage.from(COVERS_BUCKET).remove(objects);
    if (removeError !== null) return fail("internal_error", storageErrorMessage(removeError));
  }

  const { data, error } = await supabase
    .from("projects")
    .update({ cover_path: null, cover_thumb_path: null })
    .eq("id", parsedId.data)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Project not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* 4 — signed reads                                                            */
/* -------------------------------------------------------------------------- */

export type SignedCoverUrlResult =
  | { readonly ok: true; readonly thumbUrl: string | null }
  | { readonly ok: false; readonly error: ActionError };

/**
 * A one-hour signed URL for a project's cover thumb, for the slide-over's initial render.
 *
 * The canvas does not use this — it would be one request per cloud. `src/lib/data/loaders.ts`
 * signs the whole set in one batch and ships the map with the snapshot; this is the single-row
 * case, the mirror of `signedAttachmentUrl`.
 */
export async function signedCoverUrl(projectId: string): Promise<SignedCoverUrlResult> {
  const admin = await getAdminUser();
  if (admin === null) return { ok: false, error: { code: "unauthorized", message: UNAUTHORIZED } };

  const parsedId = uuidSchema.safeParse(projectId);
  if (!parsedId.success) {
    return { ok: false, error: { code: "validation_failed", message: tr("Invalid project.") } };
  }

  const supabase = createServiceClient();

  const { data: project, error: lookupError } = await supabase
    .from("projects")
    .select("cover_thumb_path")
    .eq("id", parsedId.data)
    .maybeSingle();

  if (lookupError !== null) {
    return { ok: false, error: { code: "internal_error", message: dbErrorMessage(lookupError) } };
  }
  if (project === null) {
    return { ok: false, error: { code: "not_found", message: tr("Project not found.") } };
  }

  return { ok: true, thumbUrl: await signCoverThumb(supabase, project.cover_thumb_path) };
}
