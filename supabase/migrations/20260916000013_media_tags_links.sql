-- docs/adr/0008-project-media-tags-links-archive.md · docs/01-DATA-MODEL.md §9
--
-- What projects and tasks carry besides text: cover images per project, floating tags that link
-- to one or more projects, related GitHub repos / websites per project, media (images, files,
-- URLs) on tasks, and an archive that eventually drops the files attached to finished work.
--
-- This migration is the *shape* only: enums, columns, tables and indexes. The archive
-- function/trigger (000014), the project_stats recreate (000015), RLS (000016) and the storage
-- buckets/policies (000017) follow in their own files. Migrations are append-only,
-- so 000001-000012 are untouched.

-- 1. enums ------------------------------------------------------------------
-- Same guarded shape as 20260916000002_enums.sql: `create type` has no IF NOT EXISTS.
-- tag_colour is deliberately closed to the brand palette (docs/03): teal = healthy/flow,
-- terracotta + orange = urgency/HITL/AI working, muted = neutral. No free-form hex.
do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'tag_colour') then
    create type public.tag_colour as enum ('teal','terracotta','orange','muted');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'link_kind') then
    create type public.link_kind as enum ('github','website','docs','other');
  end if;

  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'attachment_kind') then
    create type public.attachment_kind as enum ('image','file','url');
  end if;
end $$;

-- 2. project covers ---------------------------------------------------------
-- Object paths inside the private `project-covers` bucket (000017), not URLs: the app mints
-- short-lived signed URLs with the service role. cover_thumb_path is the canvas-sized
-- derivative produced at upload time so the canvas never downloads the full image.
alter table public.projects add column if not exists cover_path       text;
alter table public.projects add column if not exists cover_thumb_path text;

comment on column public.projects.cover_path is
  'storage.objects.name inside the private project-covers bucket. Null = no cover.';
comment on column public.projects.cover_thumb_path is
  'Canvas-sized derivative of cover_path in the same bucket. Null = use cover_path.';

-- 3. tags -------------------------------------------------------------------
-- A tag is a first-class floating node on the canvas that links to one or more projects, hence
-- `position`: the same {x,y} React Flow coordinate pair that projects.position_x/y carry, but as
-- jsonb because a tag node has no other geometry and this keeps tag CRUD to one column.
create table if not exists public.tags (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(name) between 1 and 40),
  slug       text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  colour     public.tag_colour not null default 'teal',
  "position" jsonb not null default '{"x":0,"y":0}'::jsonb
    check (jsonb_typeof("position"->'x') = 'number' and jsonb_typeof("position"->'y') = 'number'),
  created_at timestamptz not null default now()
);
comment on table public.tags is
  'Floating tag nodes on the neural canvas. Colour is limited to the brand palette; position is the React Flow {x,y} of the node.';

-- Case-insensitive uniqueness on the display name (the slug carries its own unique constraint).
create unique index if not exists tags_name_ci_idx on public.tags (lower(name));

create table if not exists public.project_tags (
  project_id uuid not null references public.projects(id) on delete cascade,
  tag_id     uuid not null references public.tags(id)     on delete cascade,
  created_at timestamptz not null default now(),
  primary key (project_id, tag_id)
);
comment on table public.project_tags is
  'Many-to-many: one tag node can float over several projects. Cascades from both sides.';

-- The PK covers (project_id, tag_id); the reverse direction ("which projects wear this tag",
-- which is what the canvas edge renderer asks) needs its own index.
create index if not exists project_tags_tag_idx on public.project_tags (tag_id);

-- 4. project links ----------------------------------------------------------
-- Related GitHub repos and websites of a project. https only -- these are rendered as links in
-- the project slide-over, so http:// / javascript: / data: are rejected at the database rather
-- than trusted to the form.
create table if not exists public.project_links (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  kind       public.link_kind not null default 'other',
  url        text not null
    constraint project_links_url_https check (url ~ '^https://' and char_length(url) between 12 and 2048),
  label      text check (label is null or char_length(label) between 1 and 120),
  sort_order integer not null default 0,
  meta       jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
comment on table public.project_links is
  'Related repos / sites / docs per project. meta caches fetched metadata (stars, last commit, favicon) so the UI never calls GitHub on render.';
comment on column public.project_links.meta is
  'Cached, best-effort metadata refreshed server-side. Never authoritative; may be {}.';

create index if not exists project_links_project_idx on public.project_links (project_id, sort_order);

-- 5. task attachments -------------------------------------------------------
-- Images, files and related URLs on a task.
-- kind image/file => the bytes live in the private `task-media` bucket (storage_path, plus
-- thumb_path for the optimised derivative). kind url => nothing is stored, only the link.
-- The check keeps the two worlds from mixing, which is what makes the archive purge safe:
-- "has a storage_path" is exactly "owns bytes that must be deleted".
create table if not exists public.task_attachments (
  id           uuid primary key default gen_random_uuid(),
  task_id      uuid not null references public.tasks(id) on delete cascade,
  kind         public.attachment_kind not null,
  storage_path text,
  thumb_path   text,
  url          text,
  mime         text,
  size_bytes   bigint check (size_bytes is null or size_bytes >= 0),
  width        integer check (width  is null or width  > 0),
  height       integer check (height is null or height > 0),
  label        text check (label is null or char_length(label) between 1 and 200),
  created_by   text not null default 'admin',   -- actor: 'admin', api key name, 'atlas', 'guest:<link id>'
  created_at   timestamptz not null default now(),
  constraint task_attachments_payload check (
    (kind in ('image','file') and storage_path is not null and url is null)
    or
    (kind = 'url' and url is not null and storage_path is null and thumb_path is null)
  ),
  constraint task_attachments_url_https check (url is null or url ~ '^https://')
);
comment on table public.task_attachments is
  'Images, files and links on a task. image/file own bytes in the private task-media bucket; url owns nothing. Purged by the archive (see archive_purge_queue).';
comment on column public.task_attachments.thumb_path is
  'Optimised derivative written at upload time so lists never download originals.';
comment on column public.task_attachments.created_by is
  'Actor string, same vocabulary as task_events.actor.';

create index if not exists task_attachments_task_idx on public.task_attachments (task_id, created_at desc);

-- 6. archive ----------------------------------------------------------------
-- Finished tasks go to the archive and lose the files attached to them.
-- archived_at is the archive flag; it is set by public.archive_done_tasks() (000014), never by
-- the UI, and it is independent of status so an archived task keeps its done/cancelled history.
alter table public.tasks add column if not exists archived_at timestamptz;
comment on column public.tasks.archived_at is
  'Set by public.archive_done_tasks(). Archived tasks are excluded from project_stats and from the default board.';

create index if not exists tasks_archived_idx on public.tasks (archived_at) where archived_at is not null;

-- The open-work indexes from 000003 do not know about archiving; this one serves the board,
-- which is "not archived" first and status second.
create index if not exists tasks_live_project_idx on public.tasks (project_id, status) where archived_at is null;

-- Storage objects whose task got archived. Deliberately *not* foreign-keyed to
-- task_attachments/tasks: the row must outlive the attachment (the drain deletes the bytes
-- first, then the row) and a cascade would silently drop the work item and orphan the bytes in
-- the bucket forever. Filled by a trigger in 000014; drained by /api/cron/archive
-- with the service role.
create table if not exists public.archive_purge_queue (
  id            bigint generated always as identity primary key,
  attachment_id uuid not null,
  task_id       uuid not null,
  bucket_id     text not null default 'task-media',
  storage_path  text not null,
  thumb_path    text,
  queued_at     timestamptz not null default now(),
  attempts      integer not null default 0,
  purged_at     timestamptz,
  last_error    text
);
comment on table public.archive_purge_queue is
  'Work queue of storage objects to delete after a task was archived. Drained by /api/cron/archive with the service role; rows are kept with purged_at set as an audit trail.';

create unique index if not exists archive_purge_queue_attachment_idx on public.archive_purge_queue (attachment_id);
create index if not exists archive_purge_queue_pending_idx on public.archive_purge_queue (queued_at) where purged_at is null;
