-- docs/01-DATA-MODEL.md §5
-- Realtime publication. RLS applies to Realtime, so only the admin session
-- receives changes. `alter publication ... add table` is not idempotent, hence
-- the membership check.
do $$
declare
  t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  foreach t in array array['projects','project_edges','tasks','approvals'] loop
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
    ) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
