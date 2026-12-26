-- docs/adr/0008-project-media-tags-links-archive.md · docs/01-DATA-MODEL.md §9
--
-- Tags are canvas nodes in their own right (a tag carries its own `position`, exactly like a
-- project cloud does), and `project_tags` is what draws the dashed edge from a tag to every
-- project wearing it. Both therefore have to reach the browser over Realtime the same way
-- `projects` / `project_edges` do, or a tag renamed, recoloured, moved or re-assigned in one
-- tab would sit stale in another until the next server render.
--
-- Same membership-checked shape as 20260916000007_realtime.sql: `alter publication ... add
-- table` is not idempotent, and migrations are append-only, so 000007 is untouched.
--
-- RLS still applies to Realtime: `admin_all` on both tables (000016) means only the admin
-- session ever receives a row.
--
-- Note on DELETE payloads: Postgres sends the replica identity only. Both tables keep the
-- default (their primary key), so a delete arrives as `{id}` for `tags` and as the composite
-- `{project_id, tag_id}` for `project_tags` — which is exactly what `src/lib/data/reduce.ts`
-- keys those two tables on.
do $$
declare
  t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  foreach t in array array['tags','project_tags'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
