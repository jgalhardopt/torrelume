-- ADR-0021 D6 · docs/01-DATA-MODEL.md §9.14.5 and §9.14.6
--
-- Agent workspace, part 5 of 6: reports as an entity, and the project phase with its history.
--
-- Reports are rows torrelume renders itself, so a report can never drift from what was recorded, as a
-- separate HTML file would. Markdown up to 200 000 characters, versioned: every version is its own
-- immutable row; `series_id` groups the versions of one report, `version` counts them (unique per
-- series) and `superseded_by` points from an old version to the one that replaced it, so "the current
-- version" is `superseded_by is null`.
--
-- Phase: `idea → discovery → build → review → launch → maintain` (+ `paused`), a "where we are /
-- next" line (`phase_note`, ≤ 500), who moved it and when. Every phase change, through any writer
-- (the admin UI, agent_set_phase, server code), writes one project_phase_history row: a trigger
-- does it, so no path can skip it. Callers that know more than the row (the evidence link, the
-- mandate) pass it in transaction-local settings, which agent_set_phase (042) does.

-- 1. reports -----------------------------------------------------------------------------------------
create table if not exists public.reports (
  id                uuid primary key default gen_random_uuid(),
  series_id         uuid not null default gen_random_uuid(),
  version           integer not null default 1 check (version >= 1),
  project_id        uuid not null references public.projects(id) on delete cascade,
  task_id           uuid references public.tasks(id) on delete set null,
  title             text not null check (char_length(title) between 1 and 200),
  body_md           text not null check (char_length(body_md) between 1 and 200000),
  superseded_by     uuid references public.reports(id) on delete set null,
  author_kind       text not null check (author_kind in ('owner', 'agent')),
  author_agent_id   uuid references public.agents(id) on delete set null,
  author_mandate_id uuid references public.mandates(id) on delete restrict,
  created_at        timestamptz not null default now(),
  constraint reports_series_version_unique unique (series_id, version),
  constraint reports_not_self_superseded check (superseded_by is null or superseded_by <> id),
  constraint reports_owner_has_no_agent check (
    author_kind = 'agent' or (author_agent_id is null and author_mandate_id is null)
  )
);

comment on table public.reports is
  'Long-form markdown reports (≤ 200 000 chars) per project and optionally per task. Versioned: one immutable row per version, grouped by series_id; superseded_by points at the newer version. Rendered by torrelume. See ADR-0021 D6.';
comment on column public.reports.series_id is
  'Groups the versions of one report. A new report gets a fresh one; a new version copies it and takes version + 1.';
comment on column public.reports.superseded_by is
  'The version that replaced this one. Null = current version.';

create index if not exists reports_project_idx on public.reports (project_id, created_at desc);
create index if not exists reports_current_idx
  on public.reports (project_id, created_at desc) where superseded_by is null;
create index if not exists reports_task_idx on public.reports (task_id) where task_id is not null;

-- 2. project phase ------------------------------------------------------------------------------------
-- Fast defaults (no table rewrite). Every existing project starts at `idea`, with no history row:
-- nothing has moved yet.
alter table public.projects
  add column if not exists phase public.project_phase not null default 'idea';
alter table public.projects
  add column if not exists phase_note text check (phase_note is null or char_length(phase_note) <= 500);
alter table public.projects
  add column if not exists phase_updated_at timestamptz;
alter table public.projects
  add column if not exists phase_updated_by text
    check (phase_updated_by is null or char_length(phase_updated_by) between 1 and 96);

comment on column public.projects.phase is
  'The phase: idea → discovery → build → review → launch → maintain, or paused. Independent of status (active/paused/archived = on the canvas or not). See ADR-0021 D6.';
comment on column public.projects.phase_note is
  '"Where we are / next": one line, ≤ 500 chars.';
comment on column public.projects.phase_updated_by is
  'Who last changed phase or phase_note: owner, agent:<slug> or system. Set by trigger projects_phase_stamp; a value the client sends is overwritten.';

create table if not exists public.project_phase_history (
  id           bigint generated always as identity primary key,
  project_id   uuid not null references public.projects(id) on delete cascade,
  from_phase   public.project_phase not null,
  to_phase     public.project_phase not null,
  note         text check (note is null or char_length(note) <= 500),
  -- https, no whitespace, no < > " (it is rendered as a link): the same rule as the Zod schema.
  evidence_url text check (
    evidence_url is null
    or (evidence_url ~ '^https://[^\s<>"]+$' and char_length(evidence_url) between 12 and 2048)
  ),
  actor        text not null check (char_length(actor) between 1 and 96),
  mandate_id   uuid references public.mandates(id) on delete restrict,
  changed_at   timestamptz not null default now(),
  constraint project_phase_history_is_a_change check (from_phase <> to_phase)
);

comment on table public.project_phase_history is
  'One row per projects.phase change, written by trigger projects_phase_history: from, to, the note at the time, evidence link, actor (owner / agent:<slug> / system) and mandate. See ADR-0021 D6.';

create index if not exists project_phase_history_project_idx
  on public.project_phase_history (project_id, changed_at desc);

-- 2a. who and when ------------------------------------------------------------------------------------
-- BEFORE: stamp phase_updated_at/by on any phase or note change. The actor comes from
-- `torrelume.phase_actor` (set by agent_set_phase for its own transaction), else the admin session
-- (the owner), else `system`. A client-supplied phase_updated_by is overwritten, so it cannot be spoofed
-- through PostgREST.
create or replace function public.projects_phase_stamp()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.phase_updated_at := now();
  new.phase_updated_by := coalesce(
    nullif(current_setting('torrelume.phase_actor', true), ''),
    case when public.is_admin() then 'owner' else 'system' end
  );
  return new;
end;
$$;

comment on function public.projects_phase_stamp() is
  'BEFORE UPDATE OF phase, phase_note on projects: sets phase_updated_at and phase_updated_by (torrelume.phase_actor, else owner for the admin session, else system).';

drop trigger if exists projects_phase_stamp on public.projects;
create trigger projects_phase_stamp
  before update of phase, phase_note on public.projects
  for each row
  when (old.phase is distinct from new.phase or old.phase_note is distinct from new.phase_note)
  execute function public.projects_phase_stamp();

-- AFTER: the history row. security definer because nobody else may write project_phase_history.
create or replace function public.projects_phase_history()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_evidence text := nullif(current_setting('torrelume.phase_evidence_url', true), '');
  v_mandate  text := nullif(current_setting('torrelume.phase_mandate_id', true), '');
begin
  insert into public.project_phase_history
    (project_id, from_phase, to_phase, note, evidence_url, actor, mandate_id)
  values (
    new.id, old.phase, new.phase, new.phase_note, v_evidence,
    coalesce(new.phase_updated_by, 'system'),
    case when v_mandate ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         then v_mandate::uuid end
  );
  return null;
end;
$$;

comment on function public.projects_phase_history() is
  'AFTER UPDATE OF phase on projects: writes project_phase_history (evidence and mandate from torrelume.phase_evidence_url / torrelume.phase_mandate_id when set).';

drop trigger if exists projects_phase_history on public.projects;
create trigger projects_phase_history
  after update of phase on public.projects
  for each row
  when (old.phase is distinct from new.phase)
  execute function public.projects_phase_history();

-- 3. RLS and grants -----------------------------------------------------------------------------------
-- reports: the owner reads and writes their own through the admin session; server code reads; agents
-- will write through a mandate-checked path, never directly. History: read-only for everyone, written
-- by the trigger alone. projects keeps its existing grants and admin_all policy (000006); the new
-- columns inherit them.
alter table public.reports               enable row level security;
alter table public.project_phase_history enable row level security;

revoke all on public.reports               from public, anon, authenticated, service_role;
revoke all on public.project_phase_history from public, anon, authenticated, service_role;
revoke all on sequence public.project_phase_history_id_seq from public, anon, authenticated, service_role;

grant select, insert, update, delete on public.reports to authenticated;
grant select on public.reports               to service_role;
grant select on public.project_phase_history to authenticated, service_role;

drop policy if exists admin_all on public.reports;
create policy admin_all on public.reports
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

drop policy if exists admin_all on public.project_phase_history;
create policy admin_all on public.project_phase_history
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on function public.projects_phase_stamp()   from public, anon, authenticated, service_role;
revoke all on function public.projects_phase_history() from public, anon, authenticated, service_role;
