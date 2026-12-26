-- docs/01-DATA-MODEL.md §9.9 · docs/03-DESIGN-SYSTEM.md §1-§3
--
-- Background boxes with adjustable opacity that mark out regions of the canvas where projects
-- live.
--
-- A region is **purely visual**: a translucent rectangle painted *behind* the graph so the eye
-- reads "this corner of the canvas is Clients" without anything being reparented. It is
-- deliberately **not** a board (`20260916000021`):
--
--   * a board is a *title card* with membership (`board_projects`), a focus (`?board=<slug>`)
--     and spokes to each member — semantics the master list and the filters read;
--   * a region owns nothing. No membership table, no slug, no focus, no edges. A cloud dragged
--     into one is not "in" it; it merely sits on top of it. That is the whole contract, and it
--     is what lets the two coexist without either having to know about the other.
--
-- Because it carries no meaning, it carries no foreign key either, and the columns are exactly
-- the geometry React Flow needs plus the two paint decisions (`colour`, `opacity`).
--
-- `colour` reuses `public.tag_colour` for the third time (tags §9.3, boards §9.7, edges §9.8):
-- the palette is closed to the brand (docs/03 §1) and a fourth enum with the same four values
-- would be a fourth place to keep in step.
--
-- Migrations are append-only, so 000001-000022 are untouched. Every statement here is
-- idempotent (`create table if not exists`, a guarded `add policy`, `drop trigger if exists`
-- before `create trigger`, a membership check before `alter publication`).

-- 1. regions -----------------------------------------------------------------
create table if not exists public.regions (
  id         uuid primary key default gen_random_uuid(),
  -- Defaults to '' rather than being `not null` with no default: "New region" creates the box
  -- first and the name comes later, so an unnamed region is a legitimate resting state, not an
  -- error.
  title      text not null default '' check (char_length(title) <= 80),
  colour     public.tag_colour not null default 'teal',
  -- The fill alpha. 0.12 is the resting value docs/03 §3 wants for a backdrop: enough to read as
  -- a region, far too little to compete with a cloud. The floor keeps a region from becoming
  -- invisible furniture nobody can select; the ceiling keeps it from swallowing the graph.
  opacity    numeric(3, 2) not null default 0.12 check (opacity >= 0.02 and opacity <= 0.6),
  -- React Flow flow-space geometry. Separate columns rather than the `jsonb {x,y}` a tag or a
  -- board carries: a region is resized as well as moved, `width`/`height` need a check
  -- constraint of their own, and a check over a jsonb member cannot say ">= 120" without
  -- re-deriving the type on every row.
  x          numeric not null,
  y          numeric not null,
  width      numeric not null check (width >= 120),
  height     numeric not null check (height >= 120),
  -- Paint order *among regions only*; every region renders behind every node regardless
  -- (`RegionNode` pins the React Flow z-index at -1). Plain `int`, so "bring to front" is
  -- an increment and two regions may legitimately tie — the canvas then falls back to id order.
  z_index    integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.regions is
  'Translucent background boxes drawn behind the canvas to mark out where projects live. Purely visual: no membership, no focus, no edges; a project is never reparented by one.';
comment on column public.regions.opacity is
  'Fill alpha, 0.02-0.60. The border is painted at twice this value by `RegionNode`.';
comment on column public.regions.width is
  'Flow-space width. The 120 floor is the same minimum `<NodeResizer>` enforces in the browser, so a region can never be resized into something unclickable.';
comment on column public.regions.z_index is
  'Paint order among regions. Every region still renders behind every node; this only decides which of two overlapping regions is on top.';

-- No index: `getGraph()` selects the whole (small, single-admin) table on every render and
-- orders it in TypeScript, and there is no foreign key pointing here to look up.

-- 2. updated_at --------------------------------------------------------------
-- Same moddatetime shape as `20260916000004_triggers.sql` / `20260916000021_boards.sql`.
-- A region is dragged, resized, renamed and recoloured constantly, so "last touched" is the
-- column that answers "is this box still current".
drop trigger if exists regions_set_updated_at on public.regions;
create trigger regions_set_updated_at
  before update on public.regions
  for each row execute function extensions.moddatetime(updated_at);

-- 3. RLS ---------------------------------------------------------------------
-- Same shape as `20260916000006_rls.sql` / `20260916000021_boards.sql`: RLS on, one `admin_all`
-- policy for `authenticated` gated by `public.is_admin()`, every privilege revoked from `anon`.
-- Guests, agents and Atlas never use anon/authenticated — and none of them can see a region at
-- all, because nothing outside the canvas reads this table.
alter table public.regions enable row level security;

drop policy if exists admin_all on public.regions;
create policy admin_all on public.regions
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.regions from anon;

-- The lesson of migration `000012` written down as a guard rather than a comment: Supabase's
-- default privileges grant EXECUTE to anon/authenticated on *new* functions and
-- `revoke … from public` does not undo an explicit grant. This migration adds no function; if a
-- later hand adds a `public.region…` helper here, it starts revoked.
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'region%'
  loop
    execute format('revoke all on function %s from anon, authenticated', f.sig);
  end loop;
end $$;

-- 4. Realtime ----------------------------------------------------------------
-- A region is a canvas node carrying its own geometry, so the argument `20260916000019` makes
-- for tags and `20260916000021` makes for boards applies unchanged: a region moved, resized,
-- recoloured or deleted in one tab must not sit stale in another.
--
-- `alter publication … add table` is not idempotent, hence the membership check. The replica
-- identity is the default (the primary key), so a DELETE arrives as `{id}` — which is what
-- `src/lib/data/reduce.ts` keys it on.
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'regions'
  ) then
    alter publication supabase_realtime add table public.regions;
  end if;
end $$;
