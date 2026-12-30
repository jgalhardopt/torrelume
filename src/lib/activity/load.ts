import "server-only";

/**
 * The one read behind the Atividade feed, for the `/activity` page and the Sala's
 * Atividade block: a page of `task_events`, then their tasks, then those tasks' projects (the
 * names the feed prints). Before this each surface had its own copy, and they differed: a failed
 * name read was an error in the Sala but silently blank on the page.
 *
 * Every read is bounded and names its columns. Any read that fails makes the whole feed an error,
 * never a feed with names missing (rule 10: a failed read is not an empty one).
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/db/types";

import { buildFeed, cursorFilter, type FeedAgent, type FeedCursor, type FeedItem } from "./feed";

export type FeedResult =
  | {
      readonly ok: true;
      readonly items: FeedItem[];
      /** The events read filled the page: older ones may exist (`?before=`). */
      readonly full: boolean;
    }
  | { readonly ok: false };

const FAILED = { ok: false } as const;

export interface FeedPage {
  /** Raw events to read; the feed folds the trigger's twin status rows, so it may show fewer. */
  readonly limit: number;
  /** Keyset cursor: only events strictly older than it. */
  readonly before?: FeedCursor | null;
}

function failed(what: string, error: unknown): typeof FAILED {
  console.error(`torrelume activity: failed to load ${what}`, error);
  return FAILED;
}

export async function loadFeed(
  supabase: SupabaseClient<Database>,
  { limit, before = null }: FeedPage,
): Promise<FeedResult> {
  try {
    const query = supabase
      .from("task_events")
      .select("id, task_id, type, actor, payload, created_at")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit);
    const events = before === null ? await query : await query.or(cursorFilter(before));
    if (events.error !== null) return failed("events", events.error.message);
    const rows = events.data ?? [];
    if (rows.length === 0) return { ok: true, items: [], full: false };

    const taskIds = [...new Set(rows.map((event) => event.task_id))];
    const tasks = await supabase
      .from("tasks")
      .select("id, title, project_id")
      .in("id", taskIds)
      .limit(taskIds.length);
    if (tasks.error !== null) return failed("task names", tasks.error.message);

    const projectIds = [
      ...new Set(
        (tasks.data ?? []).map((task) => task.project_id).filter((id): id is string => id !== null),
      ),
    ];
    let projects: { id: string; name: string }[] = [];
    if (projectIds.length > 0) {
      const read = await supabase
        .from("projects")
        .select("id, name")
        .in("id", projectIds)
        .limit(projectIds.length);
      if (read.error !== null) return failed("project names", read.error.message);
      projects = read.data ?? [];
    }

    // The agents' own names, when an agent or a colleague did something (a small table, read whole).
    let agents: FeedAgent[] = [];
    if (rows.some((event) => /^(agent|hermes|person):/i.test(event.actor.trim()))) {
      const read = await supabase
        .from("agents")
        .select("slug, name, hermes_profile, profile_id")
        .limit(500);
      if (read.error !== null) return failed("agent names", read.error.message);
      agents = read.data ?? [];
    }

    return {
      ok: true,
      items: buildFeed(rows, tasks.data ?? [], projects, agents),
      full: rows.length === limit,
    };
  } catch (error) {
    return failed("the feed", error);
  }
}
