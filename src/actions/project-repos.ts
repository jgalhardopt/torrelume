"use server";

/**
 * The GitHub repos a project is linked to (ADR-0017, docs/01 §9.13).
 *
 * The same four steps as `./links.ts` and `./projects.ts`: `getAdminUser()` → Zod →
 * the cookie-backed Supabase client (so RLS still applies) → `revalidatePath('/')`.
 *
 * Two rules live here rather than only in Postgres because the database cannot phrase
 * them for a form:
 *   - **max 2**. `ordinal in (1,2)` + `unique (project_id, ordinal)` is the real cap;
 *     this picks the lowest free ordinal and refuses a third with a sentence.
 *   - **normalised URL**. `parseProjectRepoUrl` turns
 *     `https://github.com/owner/name(.git|/)` into the canonical row and rejects a
 *     profile page or a non-GitHub host before the check constraint has to.
 */
import { tr } from "@/i18n/work";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { uuidSchema } from "@/lib/contracts/common";
import type { Tables } from "@/lib/db/types";
import { MAX_PROJECT_REPOS, parseProjectRepoUrl, type ProjectRepoRef } from "@/lib/repos/github";
import { createClient } from "@/lib/supabase/server";
import { getAdminUser } from "@/lib/supabase/session";
import type { ActionError, ActionErrorCode, ActionResult } from "./projects";
import { dbErrorMessage } from "@/lib/db/error-message";

export type ProjectRepoRow = Tables<"project_repos">;

const CANVAS_PATH = "/";

const UNAUTHORIZED = tr("Admin session required.");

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

const addSchema = z.object({
  url: z.string().trim().min(1, tr("Paste a GitHub URL.")).max(2048),
});

export type AddProjectRepoInput = z.input<typeof addSchema>;

/* -------------------------------------------------------------------------- */
/* 1 — list                                                                    */
/* -------------------------------------------------------------------------- */

export type ListProjectReposResult =
  | { readonly ok: true; readonly repos: readonly ProjectRepoRow[] }
  | { readonly ok: false; readonly error: ActionError };

export type ProjectRepoMutationResult =
  { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: ActionError };

const refuse = (code: ActionErrorCode, message: string, details?: unknown) =>
  ({
    ok: false,
    error: details === undefined ? { code, message } : { code, message, details },
  }) as const;

/** Ordered by `ordinal`: 1 (primary) first, which is the order the panel renders. */
export async function listProjectRepos(projectId: string): Promise<ListProjectReposResult> {
  const admin = await getAdminUser();
  if (admin === null) return refuse("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(projectId);
  if (!parsedId.success) return refuse("validation_failed", tr("Invalid project."));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_repos")
    .select("*")
    .eq("project_id", parsedId.data)
    .order("ordinal", { ascending: true });

  if (error !== null) return refuse("internal_error", dbErrorMessage(error));
  return { ok: true, repos: data ?? [] };
}

/* -------------------------------------------------------------------------- */
/* 2 — add                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Link a repo. The URL is normalised first; the lowest free ordinal is chosen; a third
 * repo is refused with the cap sentence rather than a raw constraint violation.
 */
export async function addProjectRepo(
  projectId: string,
  input: AddProjectRepoInput,
): Promise<ProjectRepoMutationResult> {
  const admin = await getAdminUser();
  if (admin === null) return refuse("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(projectId);
  if (!parsedId.success) return refuse("validation_failed", tr("Invalid project."));

  const parsed = addSchema.safeParse(input);
  if (!parsed.success) {
    return refuse("validation_failed", tr("Invalid repository."), flatten(parsed.error));
  }

  const ref: ProjectRepoRef | null = parseProjectRepoUrl(parsed.data.url);
  if (ref === null) {
    return refuse(
      "validation_failed",
      tr("Use a GitHub repository URL: https://github.com/owner/name."),
    );
  }

  const supabase = await createClient();

  const { data: existing, error: listError } = await supabase
    .from("project_repos")
    .select("ordinal, repo_name")
    .eq("project_id", parsedId.data);

  if (listError !== null) return refuse("internal_error", dbErrorMessage(listError));

  const taken = new Set((existing ?? []).map((row) => row.ordinal));
  if (taken.has(1) && taken.has(2)) {
    return refuse(
      "validation_failed",
      tr("Maximum of {MAX_PROJECT_REPOS} repositories per project. Remove one to add another.", {
        MAX_PROJECT_REPOS,
      }),
    );
  }

  if ((existing ?? []).some((row) => row.repo_name === ref.name)) {
    return refuse("validation_failed", tr("That repository is already linked to this project."));
  }

  const ordinal = taken.has(1) ? 2 : 1;

  const { data, error } = await supabase
    .from("project_repos")
    .insert({ project_id: parsedId.data, repo_url: ref.url, repo_name: ref.name, ordinal })
    .select("id")
    .maybeSingle();

  if (error !== null) {
    // A concurrent add took the same ordinal: the unique constraint is the real cap.
    return refuse("internal_error", dbErrorMessage(error));
  }
  if (data === null) return refuse("internal_error", tr("Could not save the repository."));

  revalidatePath(CANVAS_PATH);
  return { ok: true, id: data.id };
}

/* -------------------------------------------------------------------------- */
/* 3 — delete                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Unlink a repo. `tasks.repo_id` is `on delete set null` (docs/01 §9.13), so tasks that
 * pinned it fall back to the board default workdir instead of losing their delegation.
 */
export async function deleteProjectRepo(repoId: string): Promise<ActionResult> {
  const admin = await getAdminUser();
  if (admin === null) return fail("unauthorized", UNAUTHORIZED);

  const parsedId = uuidSchema.safeParse(repoId);
  if (!parsedId.success) return fail("validation_failed", tr("Invalid repository."));

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("project_repos")
    .delete()
    .eq("id", parsedId.data)
    .select("id");

  if (error !== null) return fail("internal_error", dbErrorMessage(error));
  if ((data ?? []).length === 0) return fail("not_found", tr("Repository not found."));

  revalidatePath(CANVAS_PATH);
  return { ok: true };
}
