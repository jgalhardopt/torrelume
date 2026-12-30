/**
 * Browser half of the upload.
 *
 * The browser never holds a Supabase key that can write to storage: the Server Action mints a
 * one-shot signed upload token with the service role (`src/actions/covers.ts`) and this sends
 * the bytes straight to Supabase Storage with it. The bytes never pass through the Next server,
 * so a 1600 px cover costs the app zero bandwidth and zero Server Action payload budget.
 *
 * Reusable (`task-media` uses it too): nothing here knows which bucket it is writing to.
 */
import { createClient } from "@/lib/supabase/client";

/** Everything `createSignedUploadUrl` hands back, plus the bucket it belongs to. */
export type SignedUploadTarget = {
  readonly bucket: string;
  readonly path: string;
  readonly token: string;
  readonly signedUrl: string;
};

export type UploadOptions = {
  /** Defaults to `blob.type`. The store refuses a type that is not on the bucket's list. */
  readonly contentType?: string;
  /** Seconds; Supabase's own default is 3600. */
  readonly cacheControl?: string;
};

/**
 * PUT `blob` to a signed upload URL. Resolves with the stored path, throws on failure so the
 * caller can use one `try` around the whole optimise → sign → upload → commit sequence.
 *
 * `upsert` is not passed here on purpose — Supabase requires it on `createSignedUploadUrl`,
 * and the action sets it there.
 */
export async function uploadWithSignedUrl(
  target: SignedUploadTarget,
  blob: Blob,
  options: UploadOptions = {},
): Promise<string> {
  const supabase = createClient();
  const contentType = options.contentType ?? blob.type;
  // The bytes travel as a form, and there the store reads the blob's own type, not the option.
  const typed = blob.type === contentType ? blob : new Blob([blob], { type: contentType });
  const { data, error } = await supabase.storage
    .from(target.bucket)
    .uploadToSignedUrl(target.path, target.token, typed, {
      contentType,
      cacheControl: options.cacheControl ?? "3600",
    });

  if (error !== null) throw new Error(error.message);
  return data?.path ?? target.path;
}
