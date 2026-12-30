-- ADR-0032 — what a signed-in person could learn without reading a row, and what the file store takes.
begin;
set local search_path = tests, public, extensions;
select plan(15);

select tests.make_user('review-owner@test.local', true) as owner_id \gset
select tests.make_user('review-ana@test.local', false) as ana \gset
select tests.make_user('review-rui@test.local', false) as rui \gset
select tests.make_project('review-a') as a \gset
select tests.make_project('review-b') as b \gset
update public.profiles set role = 'member', name = 'Ana' where id = :'ana';
update public.profiles set role = 'member', name = 'Rui' where id = :'rui';
insert into public.agents (slug, name, kind, profile_id) values
  ('review-ana', 'Ana', 'human', :'ana'), ('review-rui', 'Rui', 'human', :'rui');
insert into public.access_grants (profile_id, project_id, work) values (:'ana', :'a', 'write'), (:'rui', :'b', 'read');

-- 1. the planner tells nothing about rows that a person may not read ---------------------------------------------
select is((select array_agg(c.relname || '.' || a.attname order by 1) from pg_class c
             join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
            where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
              and coalesce(a.attstattarget, -1) <> 0), null,
          'no samples are kept of any column (a new one: alter table … alter column … set statistics 0)');
select is((select array_agg(i.relname::text order by 1) from pg_index x
             join pg_class i on i.oid = x.indexrelid join pg_class t on t.oid = x.indrelid
             join pg_attribute a on a.attrelid = i.oid and a.attnum > 0
            where t.relnamespace = 'public'::regnamespace and x.indkey[a.attnum - 1] = 0
              and coalesce(a.attstattarget, -1) <> 0), null,
          'nor of what an index works out from one (a new one: alter index … alter column <number> set statistics 0)');
select is((select count(*)::int from pg_statistic s join pg_attribute a on a.attrelid = s.starelid and a.attnum = s.staattnum
             join pg_class c on c.oid = a.attrelid
            where c.relnamespace = 'public'::regnamespace and a.attstattarget = 0), 0, 'and none are left from before');

create function pg_temp.estimate(p_who uuid, p_query text) returns numeric language plpgsql as $$
declare
  v json;
begin
  perform set_config('request.jwt.claims', tests.claims(p_who)::text, true);
  set local role authenticated;
  execute 'explain (format json) ' || p_query into v;
  reset role;
  return (v -> 0 -> 'Plan' ->> 'Plan Rows')::numeric;
end;
$$;
insert into public.organizations (name) select chr(97 + i % 3) || ' review ' || i from generate_series(1, 600) i;
insert into public.project_money_lines (project_id, kind, status, label, amount)
  select :'b', 'income', 'planned', chr(97 + i % 3) || ' line', i from generate_series(1, 600) i;
analyze public.organizations;
analyze public.project_money_lines;
select is(pg_temp.estimate(:'ana', $$select id from public.organizations where name < 'a'$$),
          pg_temp.estimate(:'ana', $$select id from public.organizations where name < 'c'$$),
          'the estimate is the same whatever a name is compared with');
select is(pg_temp.estimate(:'ana', $$select id from public.project_money_lines where label < 'a'$$),
          pg_temp.estimate(:'ana', $$select id from public.project_money_lines where label < 'c'$$), 'so is that of a line of Money');
select is(pg_temp.estimate(:'ana', format($$select id from public.project_money_lines where project_id = %L$$, :'a')),
          pg_temp.estimate(:'ana', format($$select id from public.project_money_lines where project_id = %L$$, :'b')),
          'and it does not say which project has some');

insert into public.tasks (project_id, title, deadline_at) select :'b', 'review ' || i, now() + (i || ' hours')::interval from generate_series(1, 600) i;
analyze public.tasks;
select is(pg_temp.estimate(:'ana', $$select id from public.tasks where deadline_at < now() + interval '1 hour'$$),
          pg_temp.estimate(:'ana', $$select id from public.tasks where deadline_at < now() + interval '500 hours'$$), 'nor when anything is due');

-- 2. who else can open a project is not for her to learn --------------------------------------------------------------
create function pg_temp.assign(p_to text) returns text language sql as $$
  select tests.error_as('authenticated', format($q$insert into public.tasks (project_id, title, assignee_type, assignee_id)
           values (%L, 'x', 'human', %L)$q$, (select id from public.projects where slug = 'review-b'),
           (select id from public.agents where slug = p_to)),
         tests.claims((select id from public.profiles where email = 'review-ana@test.local'))) $$;
select is(pg_temp.assign('review-rui') ~ '^42501', true, 'she cannot put a task in a project she cannot open');
select is(pg_temp.assign('review-rui'), pg_temp.assign('review-ana'), 'and the answer does not say who can open it');

-- 3. an account that moves to another mailbox ------------------------------------------------------------------------------
update public.profiles set email = 'review-moved@test.local' where id = :'ana';
select is((select format('%s|%s', count(*), min(metadata::text)) from public.audit_log where resource = 'profiles:' || :'ana' and metadata ? 'changed'),
          '1|{"changed": ["email"]}', 'is on record, without the address');

-- 4. the store takes no file that a browser would run ------------------------------------------------------------------------
select is((select allowed_mime_types && array['image/svg+xml', 'text/html', 'text/xml', 'application/xhtml+xml', 'image/*', 'text/*', '*/*']
             from storage.buckets where id = 'task-media'), false, 'task files: no SVG, no HTML, no XML, and no pattern that lets them in');
select is((select allowed_mime_types @> array['application/pdf', 'image/webp', 'image/png', 'text/plain'] from storage.buckets where id = 'task-media'),
          true, 'but the ones that are only shown');

-- 5. the functions are closed to everybody but the triggers ------------------------------------------------------------------------
select is(has_function_privilege('authenticated', f, 'execute') or has_function_privilege('anon', f, 'execute'), false, f || ' cannot be called')
  from unnest(array['public.member_task_bin()', 'public.member_task_guard()', 'public.profile_email_audit()']) f;

select * from finish();
rollback;
