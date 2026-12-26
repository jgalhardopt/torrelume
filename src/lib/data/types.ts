/**
 * Shared shapes for the graph data layer.
 *
 * The canvas renders from a single `GraphSnapshot`: the server loads it once per request
 * (`./loaders`), Realtime patches it in place (`./reduce`), and `project_stats` is recomputed
 * client-side by `./stats` rather than re-queried, so a change is on screen in one tick.
 */
import type { Tables } from "@/lib/db/types";

export type ProjectRow = Tables<"projects">;
export type ProjectEdgeRow = Tables<"project_edges">;
export type TaskRow = Tables<"tasks">;

/** ADR-0008 §2 — a floating tag node and its many-to-many link to projects. */
export type TagRow = Tables<"tags">;
export type ProjectTagRow = Tables<"project_tags">;

/** React Flow coordinates for a tag node, decoded from `tags.position` (`jsonb`). */
export type TagPosition = { readonly x: number; readonly y: number };

/**
 * `tags.position` is `jsonb` (docs/01 §9.3), so the generated type is `Json` and the value can
 * be anything a future writer puts there. This is the one place that decodes it.
 *
 * `{"x":0,"y":0}` is the *column default*, i.e. "never placed on the canvas", and is reported
 * as `null` so the canvas can fall back to the centroid of the tag's projects instead of
 * stacking every new tag on the origin.
 */
export function tagPosition(tag: TagRow): TagPosition | null {
  const raw: unknown = tag.position;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { x, y } = raw as { x?: unknown; y?: unknown };
  if (typeof x !== "number" || typeof y !== "number") return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (x === 0 && y === 0) return null;
  return { x, y };
}

/** A board (title card) and its many-to-many membership rows. */
export type BoardRow = Tables<"boards">;
export type BoardProjectRow = Tables<"board_projects">;

/**
 * `boards.position` is `jsonb` **and nullable** (docs/01 §9.7), unlike `tags.position`, which is
 * `not null` and has to spell "never placed" as the origin. A board says it outright, so this
 * decoder has no `{0,0}` special case: `null` in, `null` out, and the canvas falls back to the
 * centroid of the board's members.
 */
export function boardPosition(board: BoardRow): TagPosition | null {
  const raw: unknown = board.position;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { x, y } = raw as { x?: unknown; y?: unknown };
  if (typeof x !== "number" || typeof y !== "number") return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

/**
 * A canvas region: a translucent box painted *behind* the graph (docs/01 §9.9).
 *
 * Purely visual. Unlike a board it owns no membership, no slug and no focus, so there is no
 * second row type beside it: a project that happens to sit inside a region's rectangle is not
 * "in" it in any sense the data layer knows about.
 */
export type RegionRow = Tables<"regions">;

/**
 * A timestamped project note (docs/01 §9.10).
 *
 * Deliberately **not** part of `GraphSnapshot`: notes are unbounded per project (a year of
 * meetings is hundreds of rows) and only ever read while one project's panel is open, so loading
 * them into the canvas snapshot would make every render pay for text nobody is looking at. They
 * are fetched on demand (`listNotes`) and kept live by their own filtered subscription
 * (`subscribeProjectNotes`).
 */
export type ProjectNoteRow = Tables<"project_notes">;

/**
 * Regions in paint order: `z_index` ascending, then `created_at`, then `id`.
 *
 * Every region renders behind every node whatever this says (`RegionNode` pins its React Flow
 * z-index), so the order only decides which of two *overlapping* regions is on top — and because
 * "bring forward" is a plain increment, two regions may legitimately tie. `created_at` then `id`
 * makes the tie deterministic rather than dependent on the order PostgREST happened to return.
 */
export function sortRegions(regions: readonly RegionRow[]): RegionRow[] {
  return [...regions].sort(
    (a, b) =>
      a.z_index - b.z_index || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
  );
}

/** Row shape of the `public.project_stats` view, exactly as generated. */
type ProjectStatsView = Tables<"project_stats">;

/**
 * Columns the view can never actually return `null` for: `project_id` is `projects.id`
 * (the group key) and every `count(...)` aggregate returns 0, not null, for an empty group.
 * `highest_priority` / `nearest_deadline` use `min(...)`, which *is* null when a project has
 * no open task, so they stay nullable.
 *
 * Writing it as a mapped type over the generated view keeps the columns in lockstep: if
 * `npm run db:types` ever adds or renames one, this file stops compiling.
 */
type NonNullStatsColumn =
  "project_id" | "pending_count" | "hitl_count" | "ai_working_count" | "done_count";

export type ProjectStats = {
  readonly [K in keyof ProjectStatsView]: K extends NonNullStatsColumn
    ? NonNullable<ProjectStatsView[K]>
    : ProjectStatsView[K];
};

/** Stats keyed by `projects.id`. One entry per project in `GraphSnapshot.projects`. */
export type ProjectStatsById = Record<string, ProjectStats>;

/**
 * Short-lived signed cover-thumb URLs, keyed by `projects.id`.
 *
 * `project-covers` is private again (`20260916000020_covers_private.sql`), so a cover URL can no
 * longer be derived from a path in the browser. The loader signs every non-null
 * `cover_thumb_path` with the service role, in one batch, and the canvas reads the result from
 * here — a project with no cover, or one whose signing failed, simply has no key.
 */
export type CoverUrlsById = Readonly<Record<string, string>>;

/**
 * Short-lived signed board-image thumb URLs, keyed by `boards.id`.
 *
 * Board images live in the *same* private `project-covers` bucket as project covers, under
 * `boards/<id>/…`, so the loader signs both sets in one `createSignedUrls` call and splits the
 * result into two maps. A board with no image, or one whose signing failed, has no key.
 */
export type BoardImageUrlsById = Readonly<Record<string, string>>;

/**
 * Everything the canvas, the master list and the inbox need for one render.
 *
 * `tasks` holds the tasks of every project in `projects` plus unfiled inbox tasks
 * (`project_id === null`); `edges` only holds edges whose endpoints are both in `projects`.
 * `tags` / `projectTags` follow the same rule: a link is kept only when its project
 * is rendered, while a tag with no visible project stays — it is a node of its own.
 */
export type GraphSnapshot = {
  readonly projects: readonly ProjectRow[];
  readonly edges: readonly ProjectEdgeRow[];
  readonly tasks: readonly TaskRow[];
  readonly stats: ProjectStatsById;
  /** Every tag, whether or not it is linked to a project (it is still a canvas node). */
  readonly tags: readonly TagRow[];
  /** Links whose `project_id` is in `projects`, same rule as `edges`. */
  readonly projectTags: readonly ProjectTagRow[];
  /**
   * Signed cover-thumb URLs for the projects that have one. Minted server-side and valid for an
   * hour; the reducer carries the map forward untouched, so a cover that appears over Realtime
   * stays unpainted until the next server render hands down a fresh map.
   */
  readonly coverUrls: CoverUrlsById;
  /**
   * Every board, whether or not it groups a project: like a tag, a board is a canvas
   * node in its own right (a title card the user placed).
   */
  readonly boards: readonly BoardRow[];
  /** Memberships whose `project_id` is in `projects`, same rule as `projectTags`. */
  readonly boardProjects: readonly BoardProjectRow[];
  /** Signed board-image thumbs, minted server-side beside `coverUrls` and carried forward. */
  readonly boardImageUrls: BoardImageUrlsById;
  /**
   * Every region, in paint order (`sortRegions`). A region references nothing, so
   * unlike `projectTags` / `boardProjects` there is no "only when its project is rendered" rule
   * to apply: a region is exactly as visible as the canvas it is drawn on.
   */
  readonly regions: readonly RegionRow[];
  /**
   * The server clock (ms) just before `getGraph()` read the rows.
   * `useLiveGraph` never trades the snapshot on screen for one read earlier (a back/forward
   * restore of a cached page, a read that lost a race). Absent on snapshots built elsewhere.
   */
  readonly readAt?: number;
  /**
   * The browser's live mark when it asked for this read (the
   * `torrelume-live-mark` cookie, `src/lib/supabase/realtime-mark.ts`): every Realtime delivery
   * marked at or below it arrived before the request, so this read holds it. `null` or absent:
   * not known (the cookie was missing), so nothing can be compared with it.
   */
  readonly liveMark?: number | null;
};
