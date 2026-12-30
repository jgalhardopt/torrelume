import { markdownToText } from "@/lib/markdown/plain";
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/db/types";
import { buildLikePattern } from "@/lib/search/query";

export interface SearchResults {
  readonly projects: { id: string; name: string; summary: string | null }[];
  readonly tasks: {
    id: string;
    title: string;
    project_id: string | null;
    project_name: string | null;
  }[];
  readonly notes: {
    id: string;
    excerpt: string;
    project_name: string | null;
    project_id: string;
  }[];
  readonly boards: { id: string; title: string; slug: string }[];
  readonly tags: { id: string; name: string; slug: string }[];
}

export const EMPTY_RESULTS: SearchResults = {
  projects: [],
  tasks: [],
  notes: [],
  boards: [],
  tags: [],
};

/** Truncates a note body for the result list. */
function excerpt(body: string): string {
  const flat = markdownToText(body);
  return flat.length <= 160 ? flat : `${flat.slice(0, 159)}…`;
}

export type SearchOutcome =
  { readonly ok: true; readonly results: SearchResults } | { readonly ok: false };

/**
 * A failed read is `{ ok: false }`, never "Sem resultados". Any of the five reads (or the
 * project-name read behind them) erroring fails the whole search: half a result list that says
 * nothing is missing is the thing this is here to prevent.
 */
export async function search(
  rawQuery: string | undefined,
  supabase: SupabaseClient<Database>,
): Promise<SearchOutcome> {
  const pattern = buildLikePattern(rawQuery);
  if (pattern === null) return { ok: true, results: EMPTY_RESULTS };

  const [projects, tasks, notes, boards, tags] = await Promise.all([
    supabase
      .from("projects")
      .select("id, name, summary")
      .ilike("name", pattern)
      .is("archived_at", null)
      .limit(10),
    supabase
      .from("tasks")
      .select("id, title, project_id")
      .ilike("title", pattern)
      .is("deleted_at", null)
      .limit(20),
    supabase
      .from("project_notes")
      .select("id, body_md, project_id")
      .ilike("body_md", pattern)
      .limit(20),
    supabase.from("boards").select("id, title, slug").ilike("title", pattern).limit(10),
    supabase.from("tags").select("id, name, slug").ilike("name", pattern).limit(10),
  ]);

  if (
    projects.error !== null ||
    tasks.error !== null ||
    notes.error !== null ||
    boards.error !== null ||
    tags.error !== null
  ) {
    return { ok: false };
  }

  // One read for every project name the results reference.
  const projectIds = [
    ...new Set(
      [...(projects.data ?? []).map((p) => p.id), ...(tasks.data ?? []).map((t) => t.project_id)]
        .concat((notes.data ?? []).map((n) => n.project_id))
        .filter((id): id is string => id !== null),
    ),
  ];
  const nameById = new Map<string, string>();
  if (projectIds.length > 0) {
    const { data, error } = await supabase.from("projects").select("id, name").in("id", projectIds);
    if (error !== null) return { ok: false };
    for (const project of data ?? []) nameById.set(project.id, project.name);
  }

  const results: SearchResults = {
    projects: projects.data ?? [],
    tasks: (tasks.data ?? []).map((task) => ({
      id: task.id,
      title: task.title,
      project_id: task.project_id,
      project_name: task.project_id === null ? null : (nameById.get(task.project_id) ?? null),
    })),
    notes: (notes.data ?? []).map((note) => ({
      id: note.id,
      excerpt: excerpt(note.body_md),
      project_name: nameById.get(note.project_id) ?? null,
      project_id: note.project_id,
    })),
    boards: boards.data ?? [],
    tags: tags.data ?? [],
  };
  return { ok: true, results };
}
