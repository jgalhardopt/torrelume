import "server-only";

/**
 * Server-side loaders for the graph.
 *
 * Every read goes through the cookie-backed client (`src/lib/supabase/server.ts`), so RLS
 * decides what comes back: everything for the owner, for another person what they were given
 * (docs/01 §5, ADR-0032). Guest and agent reads use the service client elsewhere and must not import this module. The one service-role
 * call here is `signImageUrls`, which signs private cover / board-image objects for rows RLS has
 * already released; `server-only` keeps that key off the browser.
 *
 * `project_stats` is computed in TypeScript instead of being selected, for two reasons: the
 * client has to recompute it on every Realtime event anyway (`./reduce`), and selecting the
 * view would be a second aggregate round trip over rows we already have.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { readAll } from "@/lib/db/read-all";
import type { Database, Tables } from "@/lib/db/types";
import { browserStorageUrl } from "@/lib/demo/storage-url";
import { COVERS_BUCKET } from "@/lib/media/paths";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import type { Person } from "@/lib/supabase/session";
import { computeAllStats } from "./stats";
import type {
  BoardImageUrlsById,
  BoardProjectRow,
  BoardRow,
  CoverUrlsById,
  GraphSnapshot,
  ProjectEdgeRow,
  ProjectRow,
  ProjectTagRow,
  RegionRow,
  TagRow,
  TaskRow,
} from "./types";
import { sortRegions } from "./types";

type Client = SupabaseClient<Database>;

const fail = (what: string, message: string): never => {
  throw new Error(`torrelume data: failed to load ${what} — ${message}`);
};

/**
 * Non-archived projects only. Both `status = 'archived'` and `archived_at` mark an archive
 * (docs/01 §3 defines both columns); requiring neither keeps a half-written archive hidden.
 */
const selectProjects = (supabase: Client) =>
  supabase
    .from("projects")
    .select("*")
    .is("archived_at", null)
    .neq("status", "archived")
    .order("created_at", { ascending: true });

const selectEdges = (supabase: Client) =>
  supabase.from("project_edges").select("*").order("created_at", { ascending: true });

/** The board's order: `sort_order`, then the older task, then the id so ties never move. */
const byBoardOrder = (a: TaskRow, b: TaskRow): number =>
  a.sort_order - b.sort_order ||
  Date.parse(a.created_at) - Date.parse(b.created_at) ||
  a.id.localeCompare(b.id);

/**
 * Every live task, however many there are: a single read stops at 1000 rows and dropped the newest
 * ones without a word. Archived tasks (`archived_at is not null`, ADR-0008) are finished work whose
 * files are gone, so they are left out by default; soft-deleted tasks always are.
 */
async function readTasks(supabase: Client, includeArchived: boolean) {
  const result = await readAll<TaskRow, ReturnType<typeof selectTasks>>(() =>
    selectTasks(supabase, includeArchived),
  );
  return result.error === null ? { data: result.data.sort(byBoardOrder), error: null } : result;
}

const selectTasks = (supabase: Client, includeArchived: boolean) => {
  const query = supabase.from("tasks").select("*").is("deleted_at", null);
  return includeArchived ? query : query.is("archived_at", null);
};

/**
 * Tags are canvas nodes, so every tag is loaded whether or not it is linked to a
 * project; `project_tags` is what turns into the dashed tag→cloud edges.
 */
const selectTags = (supabase: Client) =>
  supabase.from("tags").select("*").order("name", { ascending: true });

const selectProjectTags = (supabase: Client) =>
  supabase.from("project_tags").select("*").order("created_at", { ascending: true });

/**
 * Boards are canvas nodes too, so every board is loaded whether or not it groups a
 * project; `board_projects` is what turns into the dashed board→cloud edges and what the group
 * focus (`?board=<slug>`) reads to decide which clouds stay lit.
 */
const selectBoards = (supabase: Client) =>
  supabase.from("boards").select("*").order("title", { ascending: true });

const selectBoardProjects = (supabase: Client) =>
  supabase.from("board_projects").select("*").order("created_at", { ascending: true });

/**
 * Regions are canvas nodes with no relationships at all, so the whole (small) table is
 * loaded unfiltered. The order is the paint order (`sortRegions` re-applies it after the
 * reducer, which cannot ask Postgres to sort).
 */
const selectRegions = (supabase: Client) =>
  supabase
    .from("regions")
    .select("*")
    .order("z_index", { ascending: true })
    .order("created_at", { ascending: true });

/* -------------------------------------------------------------------------- */
/* Cover thumbs — signed server-side                                          */
/* -------------------------------------------------------------------------- */

/** One hour, the same window `signedCoverUrl` / `signedAttachmentUrl` promise their callers. */
const COVER_URL_TTL_SECONDS = 60 * 60;

/**
 * Sign every project cover thumb **and** every board image thumb in **one** request.
 *
 * `project-covers` is private (`20260916000020_covers_private.sql`), so the browser cannot build
 * a cover URL from a path any more. This is the only place that mints them for the canvas, and
 * it is deliberately a batch: `createSignedUrls` takes the whole path list, so thirty clouds
 * cost one storage round trip per render rather than thirty.
 *
 * Both sets share the private `project-covers` bucket (`boards/<id>/…` for a board), so
 * one `createSignedUrls` call covers the whole canvas and the result is split back into two maps
 * keyed by `projects.id` and `boards.id`.
 *
 * The **service** client is used, not the cookie-backed one: signing is a service-role operation
 * and this module is `server-only`, so the key never reaches the browser. RLS has already had
 * its say — a project only reaches this function because the admin-scoped read returned it.
 *
 * A signing failure is degraded, never thrown: a cover is decoration, and a canvas that renders
 * without one is worth more than a page that 500s.
 */
async function signImageUrls(
  projects: readonly ProjectRow[],
  boards: readonly BoardRow[],
): Promise<{ coverUrls: CoverUrlsById; boardImageUrls: BoardImageUrlsById }> {
  const withCover = projects.filter(
    (project): project is ProjectRow & { cover_thumb_path: string } =>
      typeof project.cover_thumb_path === "string" && project.cover_thumb_path.length > 0,
  );
  const withImage = boards.filter(
    (board): board is BoardRow & { image_thumb_path: string } =>
      typeof board.image_thumb_path === "string" && board.image_thumb_path.length > 0,
  );

  const paths = [
    ...withCover.map((project) => project.cover_thumb_path),
    ...withImage.map((board) => board.image_thumb_path),
  ];
  if (paths.length === 0) return { coverUrls: {}, boardImageUrls: {} };

  const supabase = createServiceClient();
  const { data, error } = await supabase.storage
    .from(COVERS_BUCKET)
    .createSignedUrls(paths, COVER_URL_TTL_SECONDS);

  if (error !== null || data === null) {
    console.error(`torrelume data: failed to sign cover thumbs — ${error?.message ?? "no data"}`);
    return { coverUrls: {}, boardImageUrls: {} };
  }

  // `createSignedUrls` answers in request order, but it also echoes each `path`, so the map is
  // built from the echo where there is one — order is not a contract worth relying on.
  const urlByPath = new Map<string, string>();
  data.forEach((entry, index) => {
    const path = entry.path ?? paths[index] ?? null;
    if (path === null || entry.error !== null) return;
    if (typeof entry.signedUrl !== "string" || entry.signedUrl.length === 0) return;
    urlByPath.set(path, browserStorageUrl(entry.signedUrl));
  });

  const coverUrls: Record<string, string> = {};
  for (const project of withCover) {
    const url = urlByPath.get(project.cover_thumb_path);
    if (url !== undefined) coverUrls[project.id] = url;
  }

  const boardImageUrls: Record<string, string> = {};
  for (const board of withImage) {
    const url = urlByPath.get(board.image_thumb_path);
    if (url !== undefined) boardImageUrls[board.id] = url;
  }

  return { coverUrls, boardImageUrls };
}

/**
 * The whole canvas in one request: eight queries fired together (no per-project N+1), then
 * stitched and rolled up locally.
 *
 * Tasks of archived projects are dropped; unfiled inbox tasks (`project_id is null`) are kept
 * because the inbox drawer reads them from the same snapshot. Edges are kept only when both
 * endpoints survived, so the canvas never references a node it does not have; a `project_tags`
 * link follows the same rule, while the tag itself always stays (it is a node of its own).
 * `board_projects` / `boards` are treated exactly like the tag pair.
 */
export async function getGraph(
  options: { includeArchived?: boolean } = {},
): Promise<GraphSnapshot> {
  const supabase = await createClient();
  // Taken before any query starts: a snapshot read later says so.
  const readAt = Date.now();

  const [
    projectsResult,
    edgesResult,
    tasksResult,
    tagsResult,
    projectTagsResult,
    boardsResult,
    boardProjectsResult,
    regionsResult,
  ] = await Promise.all([
    selectProjects(supabase),
    selectEdges(supabase),
    readTasks(supabase, options.includeArchived ?? false),
    selectTags(supabase),
    selectProjectTags(supabase),
    selectBoards(supabase),
    selectBoardProjects(supabase),
    selectRegions(supabase),
  ]);

  if (projectsResult.error) fail("projects", projectsResult.error.message);
  if (edgesResult.error) fail("project edges", edgesResult.error.message);
  if (tasksResult.error) fail("tasks", tasksResult.error.message);
  if (tagsResult.error) fail("tags", tagsResult.error.message);
  if (projectTagsResult.error) fail("project tags", projectTagsResult.error.message);
  if (boardsResult.error) fail("boards", boardsResult.error.message);
  if (boardProjectsResult.error) fail("board projects", boardProjectsResult.error.message);
  if (regionsResult.error) fail("regions", regionsResult.error.message);

  const projects: ProjectRow[] = projectsResult.data ?? [];
  const visible = new Set(projects.map((project) => project.id));

  const edges: ProjectEdgeRow[] = (edgesResult.data ?? []).filter(
    (edge) => visible.has(edge.source_id) && visible.has(edge.target_id),
  );

  const tasks: TaskRow[] = (tasksResult.data ?? []).filter(
    (task) => task.project_id === null || visible.has(task.project_id),
  );

  const tags: TagRow[] = tagsResult.data ?? [];
  const projectTags: ProjectTagRow[] = (projectTagsResult.data ?? []).filter((link) =>
    visible.has(link.project_id),
  );

  // Sorted again in TypeScript rather than trusted from the `order(...)` above: the reducer has
  // to keep the same order after a Realtime INSERT, and one comparator for both is one rule.
  const regions: RegionRow[] = sortRegions(regionsResult.data ?? []);

  const boards: BoardRow[] = boardsResult.data ?? [];
  const boardProjects: BoardProjectRow[] = (boardProjectsResult.data ?? []).filter((link) =>
    visible.has(link.project_id),
  );

  // After the rows, not alongside them: the paths to sign are only known once `projects` and
  // `boards` are in. Both live in `project-covers`, so this is still **one** storage round trip
  // for the whole canvas.
  const { coverUrls, boardImageUrls } = await signImageUrls(projects, boards);

  return {
    projects,
    edges,
    tasks,
    stats: computeAllStats(projects, tasks),
    tags,
    projectTags,
    coverUrls,
    boards,
    boardProjects,
    boardImageUrls,
    regions,
    readAt,
  };
}

export type AgentRow = Pick<Tables<"agents">, "id" | "name" | "slug" | "kind">;

/**
 * The executors the slide-over's assignee select offers. Active agents only: a
 * retired agent stays referenced by its old tasks (`on delete set null`, docs/01 §3) but must
 * not be assignable to a new one.
 *
 * The table is the owner's (it holds chat ids). Other people get names from the database: every
 * active one, so a task shows who has it; whom they may give one to is decided when they do.
 */
export async function getAgents(person: Pick<Person, "role">): Promise<AgentRow[]> {
  const supabase = await createClient();
  if (person.role === "member") {
    const { data, error } = await supabase.rpc("agent_names");
    if (error) fail("agents", error.message);
    return (data ?? [])
      .filter((agent) => agent.active)
      .map(({ id, name, kind }) => ({ id, name, kind, slug: name }))
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  }
  const { data, error } = await supabase
    .from("agents")
    .select("id, name, slug, kind")
    .eq("active", true)
    .order("kind", { ascending: true })
    .order("name", { ascending: true });

  if (error) fail("agents", error.message);
  return data ?? [];
}
