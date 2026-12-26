-- Performance: evaluate the admin check once per statement, not once per row.
--
-- Every admin policy in `public` (`admin_all` on 27 tables plus the later per-command ones, 32 in all)
-- is `using (public.is_admin())`. A bare function call in a policy is a per-row filter: Postgres runs
-- `is_admin()` (a SECURITY DEFINER function that reads `profiles`) for every candidate row, and it
-- also stops the planner from choosing a cheaper path. Wrapping the call as `(select public.is_admin())`
-- turns it into an InitPlan: it is evaluated once per statement and the result is reused. The function is
-- STABLE and depends only on `auth.uid()`, which is constant inside a statement, so the answer is the
-- same; only the number of evaluations changes. This is the pattern Supabase documents for RLS performance.
--
-- Measured on a throwaway test database with 5,000 tasks (EXPLAIN ANALYZE as `authenticated`): the canvas
-- read `select * from tasks where deleted_at is null and archived_at is null order by ...` drops from about
-- 55 ms to a few ms. On a small database the saving is about 1 ms per query, so this is headroom, not a
-- fix for a visible stall.
--
--   - Only policies in schema `public` whose USING / WITH CHECK mention `is_admin()` and are not already
--     wrapped are altered. The `storage.objects` policies belong to supabase_storage_admin and are left alone.
--   - ALTER POLICY keeps the name, command and roles; only the expressions change.
--
-- Additive in effect, idempotent (a second run finds nothing left to wrap).

do $$
declare
  r record;
  v_using text;
  v_check text;
  v_sql   text;
  v_n     int := 0;
begin
  for r in
    select schemaname, tablename, policyname, qual, with_check
      from pg_policies
     where schemaname = 'public'
       and (coalesce(qual, '') ~* '\mis_admin\(\)' or coalesce(with_check, '') ~* '\mis_admin\(\)')
       and coalesce(qual, '') !~* 'select\s+(public\.)?is_admin\(\)'
       and coalesce(with_check, '') !~* 'select\s+(public\.)?is_admin\(\)'
  loop
    v_using := case when r.qual is null then null
                    else regexp_replace(r.qual, '(public\.)?\mis_admin\(\)', '(select public.is_admin())', 'gi') end;
    v_check := case when r.with_check is null then null
                    else regexp_replace(r.with_check, '(public\.)?\mis_admin\(\)', '(select public.is_admin())', 'gi') end;
    v_sql := format('alter policy %I on %I.%I', r.policyname, r.schemaname, r.tablename);
    if v_using is not null then v_sql := v_sql || ' using (' || v_using || ')'; end if;
    if v_check is not null then v_sql := v_sql || ' with check (' || v_check || ')'; end if;
    execute v_sql;
    v_n := v_n + 1;
  end loop;
  raise notice 'rls_admin_initplan: % polic(ies) rewritten', v_n;
end
$$;
