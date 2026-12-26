-- docs/adr/0017-project-repo-bridge.md · docs/01-DATA-MODEL.md §9.13
--
-- Each project links up to two GitHub repos. A delegated task may pin one
-- (`tasks.repo_id`), and the Hermes bridge clones it into the worker's workspace and
-- creates the Kanban card as `--workspace worktree:<clone>` (ADR-0016 + ADR-0017).
-- With no `repo_id` the card keeps the earlier behaviour: a worktree of the board's
-- default_workdir (the torrelume repo itself).
--
-- Design notes:
--   * `ordinal in (1,2)` + `unique (project_id, ordinal)` is the whole "max 2" rule.
--     The app picks the lowest free ordinal and turns the constraint violation into
--     a readable error; the constraint is what makes the cap true under concurrency.
--   * `repo_url` is stored **normalised**: `https://github.com/<owner>/<name>`, no
--     trailing slash and no `.git` suffix. The code does the normalising; the two
--     checks below are what stops any other writer from drifting.
--   * `repo_name` is derived and checked, never guessed by a reader.
--   * No Realtime publication: the list is static and the panel reads it fresh.
--   * `tasks.repo_id` is `on delete set null`: removing a repo never deletes work,
--     it only unpins the tasks that pointed at it.

-- 1. project_repos -----------------------------------------------------------
create table if not exists public.project_repos (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  repo_url   text not null
    check (
      repo_url ~ '^https://github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'
      and repo_url !~ '\.git$'
    ),
  repo_name  text not null,                       -- 'owner/name', derived + checked
  ordinal    int  not null default 1 check (ordinal in (1, 2)),
  created_at timestamptz not null default now(),
  unique (project_id, ordinal),
  check (repo_name = regexp_replace(repo_url, '^https://github\.com/', ''))
);

comment on table public.project_repos is
  'Up to two linked GitHub repos per project (ADR-0017). Drives the Hermes clone cache and worktree pinning.';
comment on column public.project_repos.repo_url is
  'Normalised https://github.com/<owner>/<name>; no trailing slash, no .git suffix.';
comment on column public.project_repos.repo_name is
  'owner/name, the key of the clone in the worker''s workspace (<owner>__<name>) and the brief label.';
comment on column public.project_repos.ordinal is
  '1 = primary (the default for new tasks), 2 = secondary. Unique per project = the max-2 rule.';

-- The unique (project_id, ordinal) already indexes project_id, so listing a
-- project's repos is covered; no extra index.

-- 2. tasks.repo_id -----------------------------------------------------------
alter table public.tasks
  add column if not exists repo_id uuid references public.project_repos(id) on delete set null;

comment on column public.tasks.repo_id is
  'Pinned GitHub repo for a delegated task, or null = the board default workdir (torrelume repo).';

create index if not exists tasks_repo_idx on public.tasks (repo_id) where repo_id is not null;

-- 3. RLS ---------------------------------------------------------------------
-- Same shape as every table since 20260916000006: RLS on, one admin_all policy
-- for `authenticated` gated by public.is_admin(), every privilege revoked from
-- anon. Agents/Atlas use the service role.
alter table public.project_repos enable row level security;

drop policy if exists admin_all on public.project_repos;
create policy admin_all on public.project_repos
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.project_repos from anon;
