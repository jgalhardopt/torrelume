"use server";

/**
 * Related GitHub repos and websites per project (ADR-0008 §3, docs/01 §9.3).
 *
 * The same four steps as `./projects.ts` and `./tasks.ts`: `getAdminUser()` → Zod → the
 * **cookie-backed** client (so RLS still applies; the admin gate is defence in depth, not the
 * authorisation) → `revalidatePath('/')`. No service role here, because nothing in this module
 * touches storage.
 *
 * `refreshGithubMeta` is the one function that reaches outside. Three rules keep it cheap and
 * safe:
 *   - unauthenticated `api.github.com`, so no secret has to exist for a public repo;
 *   - a one-hour TTL read from `meta.fetched_at`, so a slide-over that opens ten times an hour
 *     calls GitHub once — `meta` is explicitly "never authoritative" (docs/01 §9.3);
 *   - it never throws and never fails the caller. GitHub being down, rate-limiting or renaming
 *     a field is not a reason for the panel to show an error: the row renders without the
 *     extra line, exactly as it does before the first refresh.
 */
import { tr } from "@/i18n/canvas";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  detectLinkKind,
  githubApiUrl,
  isHttpsUrl,
  isMetaFresh,
  parseGithubRepo,
  readGithubMeta,
} from "@/lib/attachments";
import { uuidSchema } from "@/lib/contracts/common";
import type { Json, Tables } from "@/lib/db/types";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser, getPerson } from "@/lib/supabase/session";
import type { ActionError, ActionErrorCode, ActionResult } from "./projects";
import { dbErrorMessage } from "@/lib/db/error-message";

export type ProjectLinkRow = Tables<"project_links">;

const CANVAS_PATH = "/";

const UNAUTHORIZED = tr("Admin session required.");

/** GitHub returns in well under this; anything slower is not worth holding the action open. */
const GITHUB_TIMEOUT_MS = 5_000;

const fail = (code: ActionErrorCode, message: string, details?: unknown): ActionResult => ({
  ok: false,
  error: details === undefined ? { code, message } : { code, message, details },
});

/** `{ fieldErrors }`, the same flattening `src/lib/auth/errors.ts` uses for HTTP 422. */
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

const linkKindSchema = z.enum(["github", "website", "docs", "other"]);
const labelSchema = z.string().trim().min(1).max(120);
const urlSchema = z.string().trim().min(12).max(2048);

const addSchema = z.object({
  /** Optional: when absent the kind is derived from the host (`github.com` → `github`). */
  kind: linkKindSchema.optional(),
  url: urlSchema,
  label: labelSchema.optional(),
});

const updateSchema = z
  .object({
    kind: linkKindSchema.optional(),
    url: urlSchema.optional(),
    label: labelSchema.nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, tr("Nothing to update."));

export type AddProjectLinkInput = z.input<typeof addSchema>;
export type UpdateProjectLinkInput = z.input<typeof updateSchema>;

/* -------------------------------------------------------------------------- */
/* 1 — list                                                                    */
/* -------------------------------------------------------------------------- */

export type ListProjectLinksResult =
  | { readonly ok: true; readonly links: readonly ProjectLinkRow[] }
  | { readonly ok: false; readonly error: ActionError };

export type LinkMutationResult =
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: ActionError };

const refuse = (code: ActionErrorCode, message: string, details?: unknown) =>
  ({
    ok: false,
    error: details === undefined ? { code, message } : { code, message, details },
  }) as const;

/** Ordered by `sort_order`, which is what the up/down buttons rewrite. */
export async function listProjectLinks(projectId: string): Promise<ListProjectLinksResult> {
  const person = await getPerson();
  if (person === null) return refuse("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(projectId);
  if (!parsedId.success) return refuse("validation_failed", tr("Invalid project."));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_links")
    .select("*")
    .eq("project_id", parsedId.data)
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });

  if (error !== null) return refuse("internal_error", dbErrorMessage(error));
  return { ok: true, links: data ?? [] };
}

/* -------------------------------------------------------------------------- */
/* 2 — add                                                                     */
/* -------------------------------------------------------------------------- */

export async function addProjectLink(
  projectId: string,
  input: AddProjectLinkInput,
): Promise<LinkMutationResult> {
  const person = await getPerson();
  if (person === null) return refuse("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(projectId);
  if (!parsedId.success) return refuse("validation_failed", tr("Invalid project."));

  const parsed = addSchema.safeParse(input);
  if (!parsed.success) {
    return refuse("validation_failed", tr("Invalid link."), flatten(parsed.error));
  }

  // The column constraint says `^https://`; rejecting here turns a Postgres check violation
  // into a sentence the form can show next to the field.
  if (!isHttpsUrl(parsed.data.url)) {
    return refuse("validation_failed", tr("Only https:// links."));
  }

  const supabase = await createClient();

  // New links go last. One extra read beats a `max(sort_order)` RPC for a handful of rows.
  const { data: existing, error: countError } = await supabase
    .from("project_links")
    .select("sort_order")
    .eq("project_id", parsedId.data)
    .order("sort_order", { ascending: false })
    .limit(1);

  if (countError !== null) return refuse("internal_error", dbErrorMessage(countError));

  const nextOrder = (existing?.[0]?.sort_order ?? -1) + 1;

  const { data, error } = await supabase
    .from("project_links")
    .insert({
      project_id: parsedId.data,
      kind: parsed.data.kind ?? detectLinkKind(parsed.data.url),
      url: parsed.data.url,
      label: parsed.data.label ?? null,
      sort_order: nextOrder,
    })
    .select("id")
    .maybeSingle();

  if (error !== null) return refuse("internal_error", dbErrorMessage(error));
  if (data === null) return refuse("internal_error", tr("Could not save the link."));

  revalidatePath(CANVAS_PATH);
  return { ok: true, id: data.id };
}

/* -------------------------------------------------------------------------- */
/* 3 — update / delete / reorder                                               */
/* -------------------------------------------------------------------------- */

/**
 * Patch a link. A changed URL re-derives the kind unless the caller pins one, and clears
 * `meta`: cached stars for the *previous* repo would be worse than no stars at all.
 */
export async function updateProjectLink(
  linkId: string,
  input: UpdateProjectLinkInput,
): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return fail("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(linkId);
  if (!parsedId.success) return fail("validation_failed", tr("Invalid link."));

  const parsed = updateSchema.safeParse(input);
  if (!parsed.success) {
    return fail("validation_failed", tr("Invalid link."), flatten(parsed.error));
  }

  const patch: Partial<{
    kind: ProjectLinkRow["kind"];
    url: string;
    label: string | null;
    meta: Json;
  }> = {};

  if (parsed.data.url !== undefined) {
    if (!isHttpsUrl(parsed.data.url)) return fail("validation_failed", tr("Only https:// links."));
    patch.url = parsed.data.url;
    patch.kind = parsed.data.kind ?? detectLinkKind(parsed.data.url);
    // The database empties it for other people, who may not write it.
    if (person.role !== "member") patch.meta = {};
  } else if (parsed.data.kind !== undefined) {
    patch.kind = parsed.data.kind;
  }

  if (parsed.data.label !== undefined) patch.label = parsed.data.label;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_links")
    .update(patch)
    .eq("id", parsedId.data)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Link not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

export async function deleteProjectLink(linkId: string): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return fail("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(linkId);
  if (!parsedId.success) return fail("validation_failed", tr("Invalid link."));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_links")
    .delete()
    .eq("id", parsedId.data)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Link not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

const reorderSchema = z.array(uuidSchema).min(1).max(100);

/**
 * Rewrite `sort_order` to the given order. Every update is scoped to the project as well as the
 * id, so a stray id from another project silently affects nothing instead of being reordered.
 */
export async function reorderProjectLinks(
  projectId: string,
  ids: readonly string[],
): Promise<ActionResult> {
  const person = await getPerson();
  if (person === null) return fail("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(projectId);
  if (!parsedId.success) return fail("validation_failed", tr("Invalid project."));

  const parsed = reorderSchema.safeParse(ids);
  if (!parsed.success)
    return fail("validation_failed", tr("Invalid order."), flatten(parsed.error));

  if (new Set(parsed.data).size !== parsed.data.length) {
    return fail("validation_failed", tr("Invalid order."));
  }

  const supabase = await createClient();
  let moved = 0;

  for (const [index, id] of parsed.data.entries()) {
    const { data, error } = await supabase
      .from("project_links")
      .update({ sort_order: index })
      .eq("id", id)
      .eq("project_id", parsedId.data)
      .select("id");

    if (error !== null) return fail("internal_error", dbErrorMessage(error));
    moved += (data ?? []).length;
  }
  if (person.role === "member" && moved === 0) return fail("not_found", tr("Link not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}

/* -------------------------------------------------------------------------- */
/* 4 — GitHub metadata                                                         */
/* -------------------------------------------------------------------------- */

export type RefreshGithubMetaResult =
  | { readonly ok: true; readonly meta: Json; readonly refreshed: boolean }
  | { readonly ok: false; readonly error: ActionError };

/**
 * Cache stars, description, default branch and last push for a `kind = 'github'` link.
 *
 * Returns `ok: true, refreshed: false` when the cache is still warm *or* when GitHub could not
 * be reached — the caller cannot tell the two apart, and should not need to: either way the row
 * renders whatever `meta` already holds.
 */
export async function refreshGithubMeta(linkId: string): Promise<RefreshGithubMetaResult> {
  const admin = await getAdminUser();
  if (admin === null) return refuse("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(linkId);
  if (!parsedId.success) return refuse("validation_failed", tr("Invalid link."));

  const supabase = await createClient();

  const { data: link, error: lookupError } = await supabase
    .from("project_links")
    .select("id, url, kind, meta")
    .eq("id", parsedId.data)
    .maybeSingle();

  if (lookupError !== null) return refuse("internal_error", dbErrorMessage(lookupError));
  if (link === null) return refuse("not_found", tr("Link not found."));

  const repo = parseGithubRepo(link.url);
  if (repo === null) return refuse("validation_failed", tr("This link is not a repository."));

  if (isMetaFresh(link.meta)) return { ok: true, meta: link.meta, refreshed: false };

  let payload: unknown;
  try {
    const response = await fetch(githubApiUrl(repo), {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "torrelume",
      },
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      // Next would otherwise cache this in the Data Cache too; the TTL lives in `meta`.
      cache: "no-store",
    });
    if (!response.ok) return { ok: true, meta: link.meta, refreshed: false };
    payload = await response.json();
  } catch {
    // Offline, rate-limited, timed out: never a reason to fail the caller (ADR-0008 §3).
    return { ok: true, meta: link.meta, refreshed: false };
  }

  const meta = readGithubMeta(payload, new Date().toISOString()) as unknown as Json;

  const { error } = await supabase.from("project_links").update({ meta }).eq("id", parsedId.data);

  if (error !== null) return refuse("internal_error", dbErrorMessage(error));

  revalidatePath(CANVAS_PATH);
  return { ok: true, meta, refreshed: true };
}
