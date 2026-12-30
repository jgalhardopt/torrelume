"use server";

/**
 * Task attachments: images, files and URLs (ADR-0008 §4, docs/01 §9.3).
 *
 * The same shape as `./covers.ts`, and for the same reason: minting a signed upload URL and
 * signing a private download are `storage.objects` operations the browser must not be able to
 * perform itself, so every function here starts with `getAdminUser()` and then uses the
 * **service-role** client. The gate *is* the authorisation.
 *
 * The upload is a three-step sequence, and the order matters:
 *
 *   createAttachmentUploadUrl → (browser PUTs the bytes) → commitAttachment
 *
 * Unlike a cover, the row is written **first**. A cover has a deterministic path derived from
 * its project; an attachment does not — the row's `id` is what names the object. Inserting
 * first is also what keeps the archive purge sound (ADR-0008 §5): from the moment bytes *can*
 * exist in `task-media`, a `task_attachments` row already points at them, so nothing can be
 * orphaned by a crash between the two calls. A row whose upload never completed is visible as
 * "0 B" and is deletable like any other; `commitAttachment` is what stamps the real size.
 *
 * `kind = 'url'` owns no bytes at all (the database check constraint enforces that), which is
 * why `addUrlAttachment` is a plain insert with no storage step.
 */
import { tr } from "@/i18n/work";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  MAX_ATTACHMENT_BYTES,
  extensionForMime,
  forcedDownloadName,
  isAllowedAttachmentMime,
  isHttpsUrl,
  hostnameOf,
  STORED_MIMES,
} from "@/lib/attachments";
import { uuidSchema } from "@/lib/contracts/common";
import type { Json, Tables } from "@/lib/db/types";
import { TASK_MEDIA_BUCKET, attachmentPaths } from "@/lib/media/paths";
import { createServiceClient } from "@/lib/supabase/service";
import { actorOf } from "@/lib/people/actor";
import { mayUseTask } from "@/lib/people/task-gate";
import { getPerson, type Person } from "@/lib/supabase/session";
import type { ActionError, ActionErrorCode, ActionResult } from "./projects";
import { dbErrorMessage, storageErrorMessage } from "@/lib/db/error-message";

type ServiceClient = ReturnType<typeof createServiceClient>;

export type AttachmentRow = Tables<"task_attachments">;

const CANVAS_PATH = "/";

/** docs/01 §3 — `task_events.actor` / `task_attachments.created_by` for anything done here. */

const UNAUTHORIZED = tr("Admin session required.");

/** One hour, the same window `signedAttachmentUrl` promises its callers. */
const SIGNED_URL_TTL_SECONDS = 60 * 60;

const fail = (code: ActionErrorCode, message: string, details?: unknown): ActionResult => ({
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

/**
 * Append the `comment`-type `task_events` row ADR-0008 asks for, in the vocabulary
 * `src/actions/tasks.ts` already writes (`created | update | status | comment`). A failed event
 * must not fail the mutation that already committed, so it is reported and swallowed.
 */
async function recordEvent(
  supabase: ServiceClient,
  person: Person,
  taskId: string,
  message: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const { error } = await supabase.from("task_events").insert({
    task_id: taskId,
    type: "comment",
    actor: actorOf(person),
    payload: { via: "ui", message, ...payload } as Json,
  });

  if (error !== null) {
    console.error(`torrelume attachments: task_events insert failed — ${error.message}`);
  }
}

/* -------------------------------------------------------------------------- */
/* 1 — list                                                                    */
/* -------------------------------------------------------------------------- */

export type ListAttachmentsResult =
  | { readonly ok: true; readonly attachments: readonly AttachmentRow[] }
  | { readonly ok: false; readonly error: ActionError };

const refuseList = (code: ActionErrorCode, message: string): ListAttachmentsResult => ({
  ok: false,
  error: { code, message },
});

/** Newest first, matching `task_attachments_task_idx` (docs/01 §9.3). */
export async function listTaskAttachments(taskId: string): Promise<ListAttachmentsResult> {
  const person = await getPerson();
  if (person === null) return refuseList("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(taskId);
  if (!parsedId.success) return refuseList("validation_failed", tr("Invalid task."));

  if (!(await mayUseTask(person, { task: parsedId.data }, "read"))) {
    return refuseList("not_found", tr("Task not found."));
  }
  const supabase = createServiceClient();
  const { data, error } = await supabase
    .from("task_attachments")
    .select("*")
    .eq("task_id", parsedId.data)
    .order("created_at", { ascending: false });

  if (error !== null) return refuseList("internal_error", dbErrorMessage(error));
  return { ok: true, attachments: data ?? [] };
}

/* -------------------------------------------------------------------------- */
/* 2 — sign an upload                                                          */
/* -------------------------------------------------------------------------- */

const labelSchema = z.string().trim().min(1).max(200);

const uploadSchema = z.object({
  kind: z.enum(["image", "file"]),
  mime: z.string().min(1).max(255),
  size: z.number().int().min(0).max(MAX_ATTACHMENT_BYTES),
  label: labelSchema.optional(),
});

export type CreateAttachmentUploadInput = z.input<typeof uploadSchema>;

export type AttachmentUploadTargets = {
  readonly attachmentId: string;
  readonly path: string;
  readonly signedUrl: string;
  readonly token: string;
  /** Images only — `makeVariants` produces a thumb and the panel renders it. */
  readonly thumbPath?: string;
  readonly thumbSignedUrl?: string;
  readonly thumbToken?: string;
};

export type CreateAttachmentUploadResult =
  | ({ readonly ok: true } & AttachmentUploadTargets)
  | { readonly ok: false; readonly error: ActionError };

const refuseUpload = (
  code: ActionErrorCode,
  message: string,
  details?: unknown,
): CreateAttachmentUploadResult => ({
  ok: false,
  error: details === undefined ? { code, message } : { code, message, details },
});

/**
 * Insert the row, then mint one (image: two) one-shot signed upload URL(s) for it.
 *
 * `upsert: true` is safe here precisely because the path contains the row id: the only writer
 * that can ever target it is this same upload, so `upsert` only covers a retry.
 */
export async function createAttachmentUploadUrl(
  taskId: string,
  input: CreateAttachmentUploadInput,
): Promise<CreateAttachmentUploadResult> {
  const person = await getPerson();
  if (person === null) return refuseUpload("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(taskId);
  if (!parsedId.success) return refuseUpload("validation_failed", tr("Invalid task."));

  const parsed = uploadSchema.safeParse(input);
  if (!parsed.success) {
    return refuseUpload("validation_failed", tr("Invalid attachment."), flatten(parsed.error));
  }

  const { kind, mime, size, label } = parsed.data;

  if (!isAllowedAttachmentMime(mime)) {
    return refuseUpload("validation_failed", tr("File type not accepted."));
  }
  if (size > MAX_ATTACHMENT_BYTES) {
    return refuseUpload("validation_failed", tr("The file is larger than 10 MB."));
  }

  if (!(await mayUseTask(person, { task: parsedId.data }, "write"))) {
    return refuseUpload("not_found", tr("Task not found."));
  }
  const supabase = createServiceClient();

  // The service role bypasses RLS, so an unknown task id would happily mint a token and leave
  // bytes in the bucket with no task behind them. One cheap lookup closes that.
  const { data: task, error: lookupError } = await supabase
    .from("tasks")
    .select("id")
    .eq("id", parsedId.data)
    .is("deleted_at", null)
    .maybeSingle();

  if (lookupError !== null) return refuseUpload("internal_error", dbErrorMessage(lookupError));
  if (task === null) return refuseUpload("not_found", tr("Task not found."));

  const withThumb = kind === "image";

  // The id is generated here rather than by the column default, so the object paths (which
  // embed it) and the row can be written in one statement instead of insert-then-update.
  const attachmentId = crypto.randomUUID();
  const paths = attachmentPaths(parsedId.data, attachmentId, extensionForMime(mime));

  const { data: row, error: insertError } = await supabase
    .from("task_attachments")
    .insert({
      id: attachmentId,
      task_id: parsedId.data,
      kind,
      storage_path: paths.path,
      thumb_path: withThumb ? paths.thumbPath : null,
      mime,
      // Another person's is 0 until `commitAttachment` has seen the bytes, and is not signed before: the
      // upload link outlives this request, and their access.
      size_bytes: person.role === "member" ? 0 : size,
      label: label ?? null,
      created_by: actorOf(person),
    })
    .select("id")
    .maybeSingle();

  if (insertError !== null) return refuseUpload("internal_error", dbErrorMessage(insertError));
  if (row === null) return refuseUpload("internal_error", tr("Could not create the attachment."));

  const storage = supabase.storage.from(TASK_MEDIA_BUCKET);
  // The link outlives this request. Another person's must not replace a file that is already there: they
  // could swap it after it was accepted, or after their access ended. A retry gets a new attachment.
  const upsert = person.role !== "member";
  const full = await storage.createSignedUploadUrl(paths.path, { upsert });
  if (full.error !== null) return refuseUpload("internal_error", storageErrorMessage(full.error));

  if (!withThumb) {
    return {
      ok: true,
      attachmentId: row.id,
      path: paths.path,
      signedUrl: full.data.signedUrl,
      token: full.data.token,
    };
  }

  const thumb = await storage.createSignedUploadUrl(paths.thumbPath, { upsert });
  if (thumb.error !== null) return refuseUpload("internal_error", storageErrorMessage(thumb.error));

  return {
    ok: true,
    attachmentId: row.id,
    path: paths.path,
    signedUrl: full.data.signedUrl,
    token: full.data.token,
    thumbPath: paths.thumbPath,
    thumbSignedUrl: thumb.data.signedUrl,
    thumbToken: thumb.data.token,
  };
}

/* -------------------------------------------------------------------------- */
/* 3 — commit                                                                  */
/* -------------------------------------------------------------------------- */

const commitSchema = z.object({
  width: z.number().int().positive().max(20_000).optional(),
  height: z.number().int().positive().max(20_000).optional(),
  size_bytes: z.number().int().min(0).max(MAX_ATTACHMENT_BYTES),
});

export type CommitAttachmentInput = z.input<typeof commitSchema>;

/**
 * Stamp the real dimensions and size, once the bytes are actually in the bucket.
 *
 * The existence check is the same one `commitProjectCover` performs, for the same reason: a
 * crashed upload must not leave a row the panel renders as a broken image. The client sends no
 * path — the row already holds it — so there is nothing untrusted to validate here.
 */
export async function commitAttachment(
  attachmentId: string,
  input: CommitAttachmentInput,
): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return fail("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(attachmentId);
  if (!parsedId.success) return fail("validation_failed", tr("Invalid attachment."));

  const parsed = commitSchema.safeParse(input);
  if (!parsed.success)
    return fail("validation_failed", tr("Invalid attachment."), flatten(parsed.error));

  if (!(await mayUseTask(person, { attachment: parsedId.data }, "write"))) {
    return fail("not_found", tr("Attachment not found."));
  }
  const supabase = createServiceClient();

  const { data: row, error: lookupError } = await supabase
    .from("task_attachments")
    .select("id, task_id, storage_path, thumb_path")
    .eq("id", parsedId.data)
    .maybeSingle();

  if (lookupError !== null) return fail("internal_error", dbErrorMessage(lookupError));
  if (row === null) return fail("not_found", tr("Attachment not found."));
  if (row.storage_path === null)
    return fail("validation_failed", tr("This attachment has no file."));

  const { dir } = attachmentPaths(row.task_id, row.id);
  const { data: objects, error: listError } = await supabase.storage
    .from(TASK_MEDIA_BUCKET)
    .list(dir, { limit: 1000 });

  if (listError !== null) return fail("internal_error", storageErrorMessage(listError));

  const present = new Set((objects ?? []).map((object) => `${dir}/${object.name}`));
  if (!present.has(row.storage_path)) {
    return fail("not_found", tr("The file did not reach storage."));
  }

  const { error } = await supabase
    .from("task_attachments")
    .update({
      size_bytes: parsed.data.size_bytes,
      width: parsed.data.width ?? null,
      height: parsed.data.height ?? null,
      // A browser that could not encode WebP uploads no thumb; do not promise one.
      thumb_path: row.thumb_path !== null && present.has(row.thumb_path) ? row.thumb_path : null,
    })
    .eq("id", row.id);

  if (error !== null) return fail("internal_error", dbErrorMessage(error));

  await recordEvent(supabase, person, row.task_id, tr("attachment added"), {
    attachment_id: row.id,
  });
  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* 4 — URL attachments                                                         */
/* -------------------------------------------------------------------------- */

const urlSchema = z.object({
  url: z.string().trim().min(12).max(2048),
  label: labelSchema.optional(),
});

export type AddUrlAttachmentInput = z.input<typeof urlSchema>;

export type AttachmentMutationResult =
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: ActionError };

/**
 * A link on a task. `https://` only — the column constraint says so, but rejecting here means
 * the user gets "só links https" instead of a Postgres check-violation string.
 */
export async function addUrlAttachment(
  taskId: string,
  input: AddUrlAttachmentInput,
): Promise<AttachmentMutationResult> {
  const person = await getPerson();
  if (person === null) return { ok: false, error: { code: "unauthorized", message: UNAUTHORIZED } };

  const parsedId = uuidSchema.safeParse(taskId);
  if (!parsedId.success) {
    return { ok: false, error: { code: "validation_failed", message: tr("Invalid task.") } };
  }

  const parsed = urlSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      error: {
        code: "validation_failed",
        message: tr("Invalid link."),
        details: flatten(parsed.error),
      },
    };
  }

  if (!isHttpsUrl(parsed.data.url)) {
    return { ok: false, error: { code: "validation_failed", message: tr("Only https:// links.") } };
  }

  if (!(await mayUseTask(person, { task: parsedId.data }, "write"))) {
    return { ok: false, error: { code: "not_found", message: tr("Task not found.") } };
  }
  const supabase = createServiceClient();
  const host = hostnameOf(parsed.data.url);

  const { data, error } = await supabase
    .from("task_attachments")
    .insert({
      task_id: parsedId.data,
      kind: "url",
      url: parsed.data.url,
      // The hostname is the useful default: "github.com" reads better than the raw URL.
      label: parsed.data.label ?? (host.length > 0 ? host : null),
      created_by: actorOf(person),
    })
    .select("id")
    .maybeSingle();

  if (error !== null)
    return { ok: false, error: { code: "internal_error", message: dbErrorMessage(error) } };
  if (data === null) {
    return { ok: false, error: { code: "internal_error", message: tr("Could not save.") } };
  }

  await recordEvent(supabase, person, parsedId.data, tr("attachment added"), {
    attachment_id: data.id,
  });
  revalidatePath(CANVAS_PATH);
  return { ok: true, id: data.id };
}

/* -------------------------------------------------------------------------- */
/* 5 — delete                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Bytes first, row second — the order ADR-0008 argues for in the archive purge. If the delete
 * succeeds and the row delete fails, the next attempt removes nothing and still clears the row;
 * the reverse order would leave bytes nobody points at.
 */
export async function deleteAttachment(attachmentId: string): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return fail("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(attachmentId);
  if (!parsedId.success) return fail("validation_failed", tr("Invalid attachment."));

  if (!(await mayUseTask(person, { attachment: parsedId.data }, "write"))) {
    return fail("not_found", tr("Attachment not found."));
  }
  const supabase = createServiceClient();

  const { data: row, error: lookupError } = await supabase
    .from("task_attachments")
    .select("id, task_id, storage_path, thumb_path")
    .eq("id", parsedId.data)
    .maybeSingle();

  if (lookupError !== null) return fail("internal_error", dbErrorMessage(lookupError));
  if (row === null) return fail("not_found", tr("Attachment not found."));

  const objects = [row.storage_path, row.thumb_path].filter(
    (path): path is string => typeof path === "string" && path.length > 0,
  );

  if (objects.length > 0) {
    const { error: removeError } = await supabase.storage.from(TASK_MEDIA_BUCKET).remove(objects);
    if (removeError !== null) return fail("internal_error", storageErrorMessage(removeError));
  }

  const { error } = await supabase.from("task_attachments").delete().eq("id", row.id);
  if (error !== null) return fail("internal_error", dbErrorMessage(error));

  await recordEvent(supabase, person, row.task_id, tr("attachment removed"), {
    attachment_id: row.id,
  });
  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* 6 — signed reads                                                            */
/* -------------------------------------------------------------------------- */

export type SignedAttachmentUrlResult =
  | {
      readonly ok: true;
      readonly url: string | null;
      readonly thumbUrl: string | null;
    }
  | { readonly ok: false; readonly error: ActionError };

/**
 * A one-hour signed download URL for a private `task-media` object (and its thumb).
 *
 * `task-media` stayed private when `project-covers` went public (`20260916000018`): a cover is
 * a project's face, an attachment can be a client's contract. Every read is signed, server-side,
 * with the service role, and the URL expires. Only a picture or a PDF is signed to open; the rest is
 * signed as a download (`forcedDownloadName`). What a file is, the store says: the type on the row is what
 * the uploader announced. "Download" is a part of the link that its reader can cut off, so what keeps a
 * hostile page from opening is the bucket, which takes none (`storedMime`).
 */
export async function signedAttachmentUrl(
  attachmentId: string,
): Promise<SignedAttachmentUrlResult> {
  const person = await getPerson();
  if (person === null) return { ok: false, error: { code: "unauthorized", message: UNAUTHORIZED } };

  const parsedId = uuidSchema.safeParse(attachmentId);
  if (!parsedId.success) {
    return { ok: false, error: { code: "validation_failed", message: tr("Invalid attachment.") } };
  }

  if (!(await mayUseTask(person, { attachment: parsedId.data }, "read"))) {
    return { ok: false, error: { code: "not_found", message: tr("Attachment not found.") } };
  }
  const supabase = createServiceClient();

  const { data: row, error: lookupError } = await supabase
    .from("task_attachments")
    .select("id, label, storage_path, thumb_path, size_bytes, created_by")
    .eq("id", parsedId.data)
    .maybeSingle();

  if (lookupError !== null) {
    return { ok: false, error: { code: "internal_error", message: dbErrorMessage(lookupError) } };
  }
  if (row === null) {
    return { ok: false, error: { code: "not_found", message: tr("Attachment not found.") } };
  }

  // Another person's file: only once it was committed, and only as a type that the bucket takes.
  const theirs = row.created_by?.startsWith("person:") === true;
  if (theirs && !row.size_bytes) return { ok: true, url: null, thumbUrl: null };

  const storage = supabase.storage.from(TASK_MEDIA_BUCKET);
  const types = new Map<string, string>();
  if (row.storage_path !== null) {
    const dir = row.storage_path.slice(0, row.storage_path.lastIndexOf("/"));
    const { data: objects } = await storage.list(dir, { limit: 100, search: row.id });
    for (const { name, metadata } of objects ?? []) {
      const type: unknown = metadata?.mimetype;
      if (typeof type === "string") types.set(`${dir}/${name}`, type);
    }
  }

  const sign = async (path: string | null): Promise<string | null> => {
    if (path === null || path.length === 0) return null;
    if (theirs && !STORED_MIMES.has(types.get(path) ?? "")) return null;
    const download = forcedDownloadName(types.get(path) ?? null, row.label, path);
    const { data, error } = await storage.createSignedUrl(
      path,
      SIGNED_URL_TTL_SECONDS,
      ...(download === null ? [] : [{ download }]),
    );
    if (error !== null) return null;
    return data?.signedUrl ?? null;
  };

  const [url, thumbUrl] = await Promise.all([sign(row.storage_path), sign(row.thumb_path)]);
  return { ok: true, url, thumbUrl };
}
