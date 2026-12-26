-- docs/01-DATA-MODEL.md §9.10 · docs/02-API-CONTRACTS.md §5.1 (ADR-0008 addendum)
--
-- Timestamped notes on a project, typed or dictated, with categories and tags. A share link can
-- let an AI agent or another person add and edit them for a limited time, such as three hours.
--
-- Two things were missing for that:
--
--   1. a place to put a note. `task_events` (docs/01 §3) is the audit trail of **one task** and
--      is append-only by design — a note is project-level, editable, categorised and tagged, so
--      forcing it into an event payload would mean a `jsonb` blob nobody can index, filter or
--      correct. `project_notes` is its own table for the same reason `project_links` is;
--   2. a second permission on a share link. `can_complete` says "this guest may tick a task".
--      Notes are a different grant — a note-taking link usually should **not** be able to close
--      anything — so `share_links.can_notes` is a separate boolean, defaulting to `false`, which
--      leaves every link minted before this migration exactly as permissive as it was.
--
-- `author_kind` + `author_label` rather than a foreign key: a note can be written by the admin
-- (a Supabase user), by an anonymous holder of a share link (no row anywhere) or by an agent that
-- only ever identifies itself with an `X-Agent-Name` header. None of those three is a `profiles`
-- or `agents` row in the general case, so the authorship is recorded as what it is — a kind and a
-- human-readable label (`admin`, `link:<share_link_id>`, `agent:<name>`).
--
-- `share_link_id` is kept *beside* the label and nulls out when the link is deleted: it is the
-- ownership key the guest API edits against ("only notes created through the SAME link"), and a
-- deleted link must not take the note it produced with it.
--
-- `source` is a text + check rather than a fourth enum: `text`/`voice`/`api` describes how the
-- body arrived, the vocabulary belongs to the client (the app can dictate into it), and a check
-- constraint can be widened in one statement where an enum value can never be removed.
--
-- Migrations are append-only, so 000001-000023 are untouched. Every statement here is
-- idempotent: a guarded `create type`, `create table if not exists`, `add column if not exists`,
-- `create index if not exists`, `drop policy/trigger if exists` before the create, and a
-- membership check before `alter publication`.

-- 1. note_category ------------------------------------------------------------
-- Same guarded shape as `20260916000002_enums.sql`. A closed enum, unlike `source`: the five
-- values are what the UI filters on and what an agent must choose between, so a sixth one is a
-- deliberate migration rather than a typo that silently creates a new bucket.
do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'note_category') then
    create type public.note_category as enum ('note','decision','meeting','idea','issue');
  end if;
end $$;

-- 2. project_notes ------------------------------------------------------------
create table if not exists public.project_notes (
  id            uuid primary key default gen_random_uuid(),
  -- Cascade: a note is *about* the project and means nothing without it. Not nullable either —
  -- unlike a task, there is no "inbox" for an unfiled note.
  project_id    uuid not null references public.projects(id) on delete cascade,
  -- 20 000 characters: long enough for a meeting transcript dictated in one go, short enough
  -- that a note can never be the reason a 64 KB API body (docs/02 header) is rejected.
  body_md       text not null check (char_length(body_md) > 0 and char_length(body_md) <= 20000),
  category      public.note_category not null default 'note',
  -- `text[]`, not a join table: a tag here is a free-form label on one note (`infra`, `client`),
  -- not the canvas node `public.tags` models (docs/01 §9.3). Normalisation (trim, lowercase,
  -- dedupe, ≤ 10, ≤ 32 chars each) is enforced by the writers, and the GIN index below makes
  -- `tags @> '{infra}'` cheap without any of the join-table bookkeeping.
  tags          text[] not null default '{}',
  -- How the body arrived. Text + check, see the header note.
  source        text not null default 'text' check (source in ('text','voice','api')),
  author_kind   text not null default 'admin' check (author_kind in ('admin','guest','agent')),
  -- `admin` · `link:<share_link_id>` · `agent:<name>`. Display only; never trusted for access.
  author_label  text not null default 'admin' check (char_length(author_label) <= 96),
  -- The link the note came in through, when it came in through one. `set null` so revoking or
  -- deleting a link never deletes the work it produced; the guest API then simply stops matching
  -- it, which is the correct outcome — nobody may edit a note whose link is gone.
  share_link_id uuid references public.share_links(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

comment on table public.project_notes is
  'Timestamped project notes (text or dictated), categorised and tagged. Written by the admin, by a share-link holder or by an agent through /api/share/:token/notes.';
comment on column public.project_notes.author_label is
  'Display authorship: "admin", "link:<share_link_id>" or "agent:<name>". Never used for access control — that is `share_link_id` and the link''s own validity.';
comment on column public.project_notes.share_link_id is
  'The share link the note arrived through, or null for an admin note. The guest API only lets a link edit or delete notes carrying its own id.';
comment on column public.project_notes.source is
  'How the body arrived: "text" (typed), "voice" (dictated / speech-to-text) or "api" (an agent POST).';

-- The panel reads "this project's notes, newest first" and nothing else, so the composite index
-- answers the whole query; the GIN index serves the `?tag=` filter.
create index if not exists project_notes_project_created_idx
  on public.project_notes (project_id, created_at desc);
create index if not exists project_notes_tags_idx
  on public.project_notes using gin (tags);

-- 3. updated_at ---------------------------------------------------------------
-- Same moddatetime shape as `20260916000004_triggers.sql`. A note is corrected in place, so
-- "created" and "last edited" are two different facts the UI shows side by side.
drop trigger if exists project_notes_set_updated_at on public.project_notes;
create trigger project_notes_set_updated_at
  before update on public.project_notes
  for each row execute function extensions.moddatetime(updated_at);

-- 4. RLS ----------------------------------------------------------------------
-- Same shape as `20260916000006_rls.sql` / `20260916000023_regions.sql`: RLS on, one `admin_all`
-- policy for `authenticated` gated by `public.is_admin()`, every privilege revoked from `anon`.
--
-- Guests and agents are **not** an exception to that. They hold no Supabase session at all; the
-- notes API runs with the service role and enforces the link's scope in TypeScript exactly the
-- way docs/01 §5 says the rest of the share surface does. There is deliberately no anon policy
-- here: a policy is a standing grant, while a share link is a revocable, expiring one.
alter table public.project_notes enable row level security;

drop policy if exists admin_all on public.project_notes;
create policy admin_all on public.project_notes
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.project_notes from anon;

-- The lesson of migration `000012` as a guard rather than a comment: Supabase grants EXECUTE
-- to anon/authenticated on *new* functions by default. This migration adds none; if a later hand
-- adds a `public.note…` helper here, it starts revoked.
do $$
declare
  f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'note%'
  loop
    execute format('revoke all on function %s from anon, authenticated', f.sig);
  end loop;
end $$;

-- 5. Realtime -----------------------------------------------------------------
-- A note written by an agent through a share link has to appear in the open panel without a
-- refresh — that is the entire point of handing a link to an agent. The argument
-- `20260916000019` makes for tags applies unchanged; the replica identity is the default (the
-- primary key), so a DELETE arrives as `{id}`, which is what `subscribeProjectNotes` keys on.
--
-- `alter publication … add table` is not idempotent, hence the membership check.
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'project_notes'
  ) then
    alter publication supabase_realtime add table public.project_notes;
  end if;
end $$;

-- 6. share_links.can_notes ----------------------------------------------------
-- A second, independent grant beside `can_complete`. `default false` is the safe direction: every
-- link that existed before this migration keeps exactly the powers it was minted with, and a
-- note-taking link is an explicit choice made in the share dialog.
alter table public.share_links
  add column if not exists can_notes boolean not null default false;

comment on column public.share_links.can_notes is
  'May the holder read and write this project''s notes through /api/share/:token/notes? Independent of `can_complete`: a note-taking link usually should not be able to close tasks.';
