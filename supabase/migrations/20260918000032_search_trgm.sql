-- Global search over tasks, projects, notes, boards and tags.
--
-- Substring search (`ILIKE '%…%'`) needs trigram indexes to avoid a seq scan; `pg_trgm` provides
-- the GIN operator class. Additive and idempotent.

create extension if not exists pg_trgm;

create index if not exists tasks_title_trgm_idx
  on public.tasks using gin (title gin_trgm_ops);

create index if not exists projects_name_trgm_idx
  on public.projects using gin (name gin_trgm_ops);

create index if not exists project_notes_body_trgm_idx
  on public.project_notes using gin (body_md gin_trgm_ops);

create index if not exists boards_title_trgm_idx
  on public.boards using gin (title gin_trgm_ops);

create index if not exists tags_name_trgm_idx
  on public.tags using gin (name gin_trgm_ops);
