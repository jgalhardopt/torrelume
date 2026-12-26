/**
 * Storage object paths for uploaded media.
 *
 * Entirely pure: nothing here talks to Supabase and nothing here reads an env var, so both the
 * server action and the browser component can build the same path and be sure they agree.
 *
 * There are no URL helpers any more. Both buckets are private
 * (`20260916000020_covers_private.sql` put `project-covers` back the way `…000017` created it),
 * so a URL is a short-lived signature only the service role can produce — `src/lib/data/loaders.ts`
 * for the canvas, `src/actions/covers.ts` and `src/actions/attachments.ts` for the slide-over.
 *
 * Paths are **deterministic**: one project has exactly one cover object and one thumb object,
 * forever. That is what lets the upload be an `upsert` instead of an insert-then-delete dance.
 * Nothing needs a `?v=` cache-buster now that the bytes are served from a signature that changes
 * on every render.
 */

/** Private since `20260916000020_covers_private.sql`. Reads are service-role signed URLs. */
export const COVERS_BUCKET = "project-covers";

/** Private. Reads go through a service-role signed URL (ADR-0008). */
export const TASK_MEDIA_BUCKET = "task-media";

const EXTENSION_BY_TYPE: Readonly<Record<string, string>> = {
  "image/webp": "webp",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/avif": "avif",
  "image/gif": "gif",
  "image/svg+xml": "svg",
};

/**
 * `image/webp` → `webp`. Unknown types collapse to `bin` rather than trusting a caller-supplied
 * string: the result goes into an object name, so it must never carry a `/`, a `.` or a `..`.
 */
export function extensionForType(type: string): string {
  const base = type.toLowerCase().split(";")[0]?.trim() ?? "";
  return EXTENSION_BY_TYPE[base] ?? "bin";
}

/** Object names may only ever gain a short alphanumeric suffix. */
const safeExtension = (ext: string): string => {
  const cleaned = ext.toLowerCase().trim();
  return /^[a-z0-9]{1,5}$/.test(cleaned) ? cleaned : "bin";
};

export type CoverPaths = {
  /** `projects/<id>` — the prefix a `storage.list()` existence check runs against. */
  readonly dir: string;
  /** `projects/<id>/cover.<ext>` — the full-size variant. */
  readonly path: string;
  /** `projects/<id>/cover.thumb.<ext>` — what the canvas node paints. */
  readonly thumbPath: string;
};

/**
 * The two object names for one project's cover.
 *
 * `thumbExt` exists for the one case `makeVariants` can produce: a browser that cannot encode
 * WebP falls back to the original bytes, so the thumb may be a JPEG. Both default to `webp`,
 * which is what every current browser actually produces.
 */
export function coverPaths(projectId: string, ext = "webp", thumbExt = "webp"): CoverPaths {
  const dir = `projects/${projectId}`;
  return {
    dir,
    path: `${dir}/cover.${safeExtension(ext)}`,
    thumbPath: `${dir}/cover.thumb.${safeExtension(thumbExt)}`,
  };
}

/** `true` when `path` is one of the two objects `coverPaths(projectId)` can produce. */
export function isCoverPath(projectId: string, path: string): boolean {
  return new RegExp(`^projects/${projectId}/cover(\\.thumb)?\\.[a-z0-9]{1,5}$`).test(path);
}

export type AttachmentPaths = {
  /** `tasks/<taskId>` — the prefix `storage.list()` checks the uploaded object against. */
  readonly dir: string;
  /** `tasks/<taskId>/<attachmentId>.<ext>` — the bytes the user picked (optimised for images). */
  readonly path: string;
  /** `tasks/<taskId>/<attachmentId>.thumb.<ext>` — only ever written for `kind = 'image'`. */
  readonly thumbPath: string;
};

/**
 * The object names for one task attachment in the private `task-media` bucket.
 *
 * Unlike a cover, an attachment path is *not* deterministic from its owner: a task holds many
 * attachments, so the row's `id` is the discriminator. The row is therefore inserted before the
 * upload URL is minted (`src/actions/attachments.ts`), which is also what makes the archive
 * purge sound — every byte in the bucket has a `task_attachments` row pointing at it from the
 * moment it can exist.
 */
export function attachmentPaths(
  taskId: string,
  attachmentId: string,
  ext = "webp",
): AttachmentPaths {
  const dir = `tasks/${taskId}`;
  const safe = safeExtension(ext);
  return {
    dir,
    path: `${dir}/${attachmentId}.${safe}`,
    thumbPath: `${dir}/${attachmentId}.thumb.${safe}`,
  };
}
