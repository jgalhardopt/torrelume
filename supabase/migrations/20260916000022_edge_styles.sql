-- docs/01-DATA-MODEL.md §9.8 · docs/03-DESIGN-SYSTEM.md §3
--
-- Makes the lines on the canvas editable: each one may have text or not, and its own look.
--
-- Two things were missing for that:
--
--   1. a **per-edge** appearance. docs/03 §3 paints an edge from its `kind` alone, which is the
--      right default but leaves the owner no way to say "this one is thicker" or "this one is
--      dotted". `style` is that override, and because it is a *sparse* object ("{}" means "paint
--      me exactly as docs/03 says"), every existing row keeps its current look with no backfill;
--   2. the same pair of fields on a **board→project** line. `board_projects` carried the
--      membership and nothing else, so a spoke could not be named ("supplies", "depends on") nor
--      quietened. `label` + `style` give it the project edge's vocabulary without inventing a
--      second edge table — `project_edges` stays the only one (docs/01 §3).
--
-- `style` is validated as *an object and nothing more*. The four keys it may carry
-- (`dash`, `colour`, `width`, `show_label`) are a UI vocabulary, not a storage contract: the app
-- owns them in `src/components/canvas/edge-style.ts` (Zod on the way in, a lenient reader on the
-- way out, so a row written by a future version still renders). A check constraint enumerating
-- them here would be a second copy of that vocabulary in a place that cannot be deployed in step
-- with the client.
--
-- `project_edges` also gains `updated_at` + moddatetime: an edge is now *edited*, not only
-- created and cut, so "when did this line last change" is worth the column — the same argument
-- `20260916000021` makes for `boards`. `board_projects` deliberately does **not** get one: its
-- replica identity is the composite pair (docs/01 §9.7) and its two new columns are the only
-- editable things on it, so the row's own `created_at` still means what it says.
--
-- Migrations are append-only, so 000001-000021 are untouched. Every statement here is
-- idempotent: `add column if not exists`, a guarded `add constraint`, `drop trigger if exists`
-- before `create trigger`.

-- 1. project_edges.style ----------------------------------------------------
alter table public.project_edges
  add column if not exists style jsonb not null default '{}'::jsonb;

comment on column public.project_edges.style is
  'Sparse per-edge appearance override: {dash?, colour?, width?, show_label?}. "{}" = paint from `kind` exactly as docs/03 §3 says. The vocabulary is owned by src/components/canvas/edge-style.ts; Postgres only guarantees it is an object.';

-- `add constraint` has no `if not exists`, so the guard is the catalogue lookup.
do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'project_edges_style_object'
  ) then
    alter table public.project_edges
      add constraint project_edges_style_object check (jsonb_typeof(style) = 'object');
  end if;
end $$;

-- 2. project_edges.updated_at -----------------------------------------------
-- `default now()` backfills existing rows with "now" rather than their `created_at`: the column
-- means "last touched", and a row that has never been edited is honestly reported as touched at
-- the moment the edit feature arrived.
alter table public.project_edges
  add column if not exists updated_at timestamptz not null default now();

comment on column public.project_edges.updated_at is
  'Kept by the moddatetime trigger. An edge is edited now (kind, label, style), not only created and cut.';

drop trigger if exists project_edges_set_updated_at on public.project_edges;
create trigger project_edges_set_updated_at
  before update on public.project_edges
  for each row execute function extensions.moddatetime(updated_at);

-- 3. board_projects.label / .style ------------------------------------------
-- The board spoke gets the project edge's two fields and nothing else: no `kind`, because a
-- membership has exactly one meaning ("this project is in this group"), and a second enum with
-- one value would be furniture.
alter table public.board_projects
  add column if not exists label text;

alter table public.board_projects
  add column if not exists style jsonb not null default '{}'::jsonb;

comment on column public.board_projects.label is
  'Optional text drawn on the board→project spoke. Null (or empty) = an unnamed line, which is what every membership created before this migration is.';
comment on column public.board_projects.style is
  'The same sparse appearance override as project_edges.style. "{}" = the straight teal 2px "10 6" spoke.';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'board_projects_style_object'
  ) then
    alter table public.board_projects
      add constraint board_projects_style_object check (jsonb_typeof(style) = 'object');
  end if;
end $$;

-- 4. Realtime ---------------------------------------------------------------
-- Nothing to add: `project_edges` joined `supabase_realtime` in 20260916000007 and
-- `board_projects` in 20260916000021. Both already publish UPDATE, which is the event an edited
-- line sends — `src/lib/data/reduce.ts` folds it in by id (edges) and by the composite pair
-- (memberships), so a line restyled in one tab restyles in another.
--
-- No RLS change either: both tables already carry the `admin_all` policy for `authenticated`
-- gated by `public.is_admin()`, with every privilege revoked from `anon` (000006 / 000021), and a
-- new column inherits the table's policies.
