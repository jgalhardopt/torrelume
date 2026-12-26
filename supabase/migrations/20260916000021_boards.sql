-- docs/adr/0008-project-media-tags-links-archive.md (addendum) · docs/01-DATA-MODEL.md §9.7
--
-- Boards group several projects under one title: a card with a title and an optional image,
-- linked to each of its projects, so that a large canvas stays grouped and easy to read.
--
-- A board is a **tag with a title card, an image and group semantics**. The shape is therefore
-- deliberately the `tags` / `project_tags` pair from `20260916000013`, with three differences:
--
--   1. it carries two storage paths (`image_path`, `image_thumb_path`) in the *existing*
--      private `project-covers` bucket under `boards/<id>/…`, so no new bucket, no new policy,
--      no second signing story — `src/lib/data/loaders.ts` signs board thumbs in the same batch
--      as the cover thumbs;
--   2. `position` is **nullable** rather than defaulting to `{"x":0,"y":0}`. A tag has to encode
--      "never placed" as the origin (the column is `not null`); a board says it outright, which
--      is what lets the canvas fall back to the centroid of its members without a sentinel;
--   3. it has `updated_at` + the moddatetime trigger, because a board is edited (renamed,
--      recoloured, re-imaged) far more than a tag is, and "when did this group last change"
--      is worth knowing.
--
-- `colour` reuses `public.tag_colour` on purpose: the palette is closed to the brand (docs/03
-- §1) and a second enum with the same four values would be two places to keep in step.
--
-- Migrations are append-only, so 000001-000020 are untouched.

-- 1. boards -----------------------------------------------------------------
create table if not exists public.boards (
  id               uuid primary key default gen_random_uuid(),
  title            text not null check (char_length(title) between 1 and 80),
  slug             text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  image_path       text,
  image_thumb_path text,
  -- Null = never placed on the canvas. When set, the same React Flow {x,y} pair `tags.position`
  -- carries; the check refuses a half-written or non-numeric coordinate pair.
  "position"       jsonb
    check (
      "position" is null
      or (
        jsonb_typeof("position"->'x') = 'number'
        and jsonb_typeof("position"->'y') = 'number'
      )
    ),
  colour           public.tag_colour not null default 'teal',
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

comment on table public.boards is
  'Title cards that group projects on the neural canvas. No content of their own: a title, an optional image and a colour from the brand palette.';
comment on column public.boards.slug is
  'Public handle used by ?board=<slug> in the canvas and the master list. Unique case-insensitively; never rewritten on rename.';
comment on column public.boards.image_path is
  'storage.objects.name inside the private project-covers bucket, under boards/<id>/. Null = no image.';
comment on column public.boards.image_thumb_path is
  'Canvas-sized derivative of image_path in the same bucket; what the board node paints.';
comment on column public.boards."position" is
  'React Flow {x,y} of the board node, or null when it has never been placed (the canvas then uses the centroid of its members).';

-- The slug is the `?board=<slug>` handle, so it has to be unique the way the URL compares it.
create unique index if not exists boards_slug_ci_idx on public.boards (lower(slug));

-- "Which board is this called?" is how the manager and the picker list them.
create index if not exists boards_title_idx on public.boards (lower(title));

-- 2. board_projects ---------------------------------------------------------
-- Many-to-many, exactly like `project_tags`: one board groups several projects, and a project
-- may sit under several boards ("Clients" and "2026", say). Cascades both ways.
create table if not exists public.board_projects (
  board_id   uuid not null references public.boards(id)   on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (board_id, project_id)
);

comment on table public.board_projects is
  'Membership: which projects a board groups. Composite PK, cascade from both sides.';

-- The PK covers (board_id, project_id); the reverse direction ("which boards is this project
-- in", which is what the slide-over picker asks) needs its own index.
create index if not exists board_projects_project_idx on public.board_projects (project_id);

-- 3. updated_at -------------------------------------------------------------
-- Same moddatetime shape as 20260916000004_triggers.sql. `board_projects` has no updated_at:
-- a membership row is inserted or deleted, never edited.
drop trigger if exists boards_set_updated_at on public.boards;
create trigger boards_set_updated_at
  before update on public.boards
  for each row execute function extensions.moddatetime(updated_at);

-- 4. RLS --------------------------------------------------------------------
-- Same shape as 20260916000006_rls.sql / 20260916000016_rls_media.sql: RLS on, one admin_all
-- policy for `authenticated` gated by public.is_admin(), every privilege revoked from anon.
-- Guests, agents and Atlas never use anon/authenticated — server code uses the service role
-- (which bypasses RLS) and enforces scope in TypeScript.
alter table public.boards         enable row level security;
alter table public.board_projects enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array['boards','board_projects'] loop
    execute format('drop policy if exists admin_all on public.%I', t);
    execute format(
      'create policy admin_all on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())',
      t
    );
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- This migration adds no function of its own (the updated_at trigger reuses
-- `extensions.moddatetime`, whose grants 20260916000011 already settled). The revoke below is
-- the lesson of migration 000012 written down as a guard rather than a comment: Supabase's
-- default privileges grant EXECUTE to anon/authenticated on *new* functions, and
-- `revoke … from public` does not undo an explicit grant. If a later hand adds a board helper
-- here, it starts revoked.
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'board%'
  loop
    execute format('revoke all on function %s from anon, authenticated', f.sig);
  end loop;
end $$;

-- 5. Realtime ---------------------------------------------------------------
-- A board is a canvas node carrying its own position, and `board_projects` is what draws the
-- dashed edge from a board to each member project — the same argument `20260916000019` makes
-- for tags. Both therefore have to reach the browser over Realtime, or a board renamed, moved
-- or re-grouped in one tab would sit stale in another.
--
-- `alter publication … add table` is not idempotent, hence the membership check.
--
-- DELETE payloads carry the replica identity only. Both tables keep the default (their primary
-- key), so a delete arrives as `{id}` for `boards` and as the composite `{board_id, project_id}`
-- for `board_projects` — exactly what `src/lib/data/reduce.ts` keys them on.
do $$
declare
  t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  foreach t in array array['boards','board_projects'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
