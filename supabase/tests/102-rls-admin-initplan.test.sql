-- 088 — admin policies call is_admin() through an InitPlan, and behave exactly as before.
begin;
set local search_path = tests, public, extensions;
select plan(7);

select tests.make_user('initplan-admin@test.local', true) as admin_id \gset
select tests.make_user('initplan-viewer@test.local', false) as viewer_id \gset
select tests.make_project('test-initplan') as proj \gset
insert into public.tasks (project_id, title) values (:'proj', 'initplan task');

-- 1. no public policy still calls is_admin() bare --------------------------------------------------------
select is((select count(*)::int from pg_policies
            where schemaname = 'public'
              and (coalesce(qual, '') ~* 'is_admin\(\)' or coalesce(with_check, '') ~* 'is_admin\(\)')
              and (coalesce(qual, '') !~* 'select\s+(public\.)?is_admin\(\)'
                   or (with_check is not null and with_check !~* 'select\s+(public\.)?is_admin\(\)'))), 0,
          'every public policy that checks is_admin() wraps it in a select');
select cmp_ok((select count(*)::int from pg_policies
                where schemaname = 'public' and policyname = 'admin_all'), '>=', 25,
              'the admin_all policies are still there');

-- 2. the plan evaluates it once: an InitPlan, not a per-row filter --------------------------------------
create function pg_temp.plan_as_admin(p_sql text, p_user uuid) returns text
language plpgsql as $$
declare
  v_line text;
  v_out  text := '';
begin
  perform set_config('request.jwt.claims', tests.claims(p_user)::text, true);
  set local role authenticated;
  for v_line in execute 'explain ' || p_sql loop
    v_out := v_out || v_line || E'\n';
  end loop;
  reset role;
  return v_out;
end
$$;
select matches(pg_temp.plan_as_admin('select id from public.tasks where deleted_at is null', :'admin_id'),
               'InitPlan', 'the tasks read plans is_admin() as an InitPlan');

-- 3. behaviour is unchanged ------------------------------------------------------------------------------
select is(tests.value_as('authenticated', 'select count(*) from public.tasks where title = $$initplan task$$',
                         tests.claims(:'viewer_id')), '0', 'non-admin still sees no task');
select is(tests.value_as('authenticated', 'select count(*) from public.tasks where title = $$initplan task$$',
                         tests.claims(:'admin_id')), '1', 'admin still reads the task');
select is(tests.sqlstate_as('authenticated',
  format($$insert into public.tasks (project_id, title) values (%L, 'x')$$, :'proj'),
  tests.claims(:'viewer_id')), '42501', 'non-admin still cannot insert (with check kept)');
select is(tests.sqlstate_as('authenticated',
  format($$insert into public.tasks (project_id, title) values (%L, 'y')$$, :'proj'),
  tests.claims(:'admin_id')), '00000', 'admin still inserts');

select * from finish();
rollback;
