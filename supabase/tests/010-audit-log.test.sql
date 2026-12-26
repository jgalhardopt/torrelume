-- audit_log is append-only for every role, service_role and the owner included (ADR-0021 D4: no
-- update or delete for any role).
begin;
set local search_path = tests, public, extensions;
select plan(52);

select tests.make_user('audit-admin@test.local', true) as admin_id \gset
select tests.make_user('audit-viewer@test.local', false) as viewer_id \gset

-- 1. writing: only through append_audit (service_role) -------------------------------------------
select is(
  tests.sqlstate_as('service_role',
    $$select public.append_audit('system', 'test.seed', 'allowed', p_metadata => '{"t": 1}')$$),
  '00000', 'service_role appends a row through append_audit');
select is(
  tests.sqlstate_as('service_role',
    $$select public.append_audit('agent', 'test.refused', 'refused', p_reason => 'scope')$$),
  '00000', 'an agent refusal is recorded (with its reason)');
select is(
  tests.sqlstate_as('service_role',
    $$select public.append_audit('agent', 'test.refused', 'refused')$$),
  '23514', 'a refusal without a reason is rejected');
select is(
  tests.sqlstate_as('service_role',
    $$select public.append_audit('sentinel', 'test.spoof', 'allowed')$$),
  '42501', 'service_role cannot write rows as the sentinel');
select is(
  tests.sqlstate_as('authenticated',
    $$select public.append_audit('owner', 'test.ui', 'allowed')$$, tests.claims(:'admin_id')),
  '42501', 'the admin session cannot call append_audit (server code only)');
select is(
  tests.sqlstate_as('service_role', $$select public.append_audit(null, 'test.null', 'allowed')$$),
  '23502', 'an actor kind is required');
select is(
  tests.sqlstate_as('service_role',
    $$select public.append_audit('agent', 'mcp.task_list', 'refused', p_reason => 'x',
             p_metadata => jsonb_build_object('m', repeat('é', 9000)))$$),
  '23514', 'metadata is capped at 16 KB in UTF-8 bytes (9000 × é = 18 000 bytes)');

select is(
  tests.sqlstate_as(r.role,
    $$insert into public.audit_log (actor_kind, action, outcome) values ('owner', 'test.direct', 'allowed')$$,
    r.claims),
  '42501', r.label || ': direct INSERT refused')
  from (values ('service_role', 'service_role', null::jsonb),
               ('authenticated (admin)', 'authenticated', tests.claims(:'admin_id')),
               ('torrelume_sentinel', 'torrelume_sentinel', null),
               ('anon', 'anon', null)) as r(label, role, claims)
 order by r.label;

select count(*) as audit_rows from public.audit_log \gset

-- 2. UPDATE / DELETE / TRUNCATE: refused for every role (8 roles x 3 verbs) -------------------------
select is(tests.sqlstate_as(r.role, s.stmt, r.claims), '42501',
          format('%s: %s refused', r.label, s.verb))
  from (values ('anon', 'anon', null::jsonb),
               ('authenticated (viewer)', 'authenticated', tests.claims(:'viewer_id')),
               ('authenticated (admin)', 'authenticated', tests.claims(:'admin_id')),
               ('service_role', 'service_role', null),
               ('torrelume_sentinel', 'torrelume_sentinel', null),
               ('torrelume_gateway', 'torrelume_gateway', null),
               ('postgres', 'postgres', null),
               ('supabase_admin (superuser)', 'supabase_admin', null)) as r(label, role, claims)
 cross join (values ('UPDATE', $$update public.audit_log set reason = 'tampered'$$),
                    ('DELETE', $$delete from public.audit_log$$),
                    ('TRUNCATE', $$truncate public.audit_log$$)) as s(verb, stmt)
 order by r.label, s.verb;

-- 3. the trigger is independent of privileges and of replica mode ----------------------------------
-- Even with every privilege granted (by the superuser), the trigger still says no.
grant update, delete, truncate on public.audit_log to postgres, service_role;

select matches(tests.error_as('postgres', $$update public.audit_log set reason = 'tampered'$$),
               '^42501 audit_log is append-only', 'postgres with UPDATE re-granted: the trigger refuses');
select matches(tests.error_as('service_role', $$delete from public.audit_log$$),
               '^42501 audit_log is append-only', 'service_role with DELETE granted: the trigger refuses');
select matches(tests.error_as('postgres', $$truncate public.audit_log$$),
               '^42501 audit_log is append-only', 'postgres with TRUNCATE re-granted: the trigger refuses');
select matches(tests.error_as('postgres', $$delete from public.audit_log where false$$),
               '^42501 audit_log is append-only', 'a statement that matches no row is refused too');

-- session_replication_role = replica skips ordinary triggers; this one is ENABLE ALWAYS.
-- MERGE and upserts reach the same trigger (the superuser holds every privilege).
select matches(tests.error_as('supabase_admin',
  $$merge into public.audit_log t using (select 1 as id) s on t.id = s.id when matched then delete$$),
  '^42501 audit_log is append-only', 'MERGE … DELETE is refused');
select matches(tests.error_as('supabase_admin',
  $$insert into public.audit_log (id, actor_kind, action, outcome) overriding system value
    values ((select min(id) from public.audit_log), 'system', 'test.upsert', 'allowed')
    on conflict (id) do update set reason = 'tampered'$$),
  '^42501 audit_log is append-only', 'INSERT … ON CONFLICT DO UPDATE is refused');

select set_config('session_replication_role', 'replica', true);
select matches(tests.error_as('postgres', $$update public.audit_log set reason = 'tampered'$$),
               '^42501 audit_log is append-only', 'replica mode, postgres: UPDATE still refused');
select matches(tests.error_as('supabase_admin', $$delete from public.audit_log$$),
               '^42501 audit_log is append-only', 'replica mode, superuser: DELETE still refused');
select matches(tests.error_as('supabase_admin', $$truncate public.audit_log$$),
               '^42501 audit_log is append-only', 'replica mode, superuser: TRUNCATE still refused');
select set_config('session_replication_role', 'origin', true);

revoke update, delete, truncate on public.audit_log from postgres, service_role;

select is((select tgenabled::text from pg_trigger
            where tgrelid = 'public.audit_log'::regclass and tgname = 'audit_log_append_only'),
          'A', 'audit_log_append_only is ENABLE ALWAYS');
select is((select count(*) from public.audit_log), :'audit_rows'::bigint,
          'no row was changed away or removed by any attempt');

-- 4. privileges as shipped -----------------------------------------------------------------------------
select ok(not has_table_privilege('postgres', 'public.audit_log', 'UPDATE')
          and not has_table_privilege('postgres', 'public.audit_log', 'DELETE')
          and not has_table_privilege('postgres', 'public.audit_log', 'TRUNCATE'),
          'postgres holds no UPDATE/DELETE/TRUNCATE privilege');
select ok(not has_table_privilege('service_role', 'public.audit_log', 'INSERT,UPDATE,DELETE,TRUNCATE'),
          'service_role holds no write privilege');
select ok(not has_table_privilege('anon', 'public.audit_log', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),
          'anon holds nothing');
select ok(has_table_privilege('torrelume_sentinel', 'public.audit_log', 'SELECT')
          and not has_table_privilege('torrelume_sentinel', 'public.audit_log', 'INSERT,UPDATE,DELETE,TRUNCATE'),
          'the sentinel reads and nothing else');

-- 5. who reads ----------------------------------------------------------------------------------------
select cmp_ok(tests.value_as('authenticated', 'select count(*) from public.audit_log',
                             tests.claims(:'admin_id'))::bigint, '>=', 2::bigint, 'the admin reads the log');
select is(tests.value_as('authenticated', 'select count(*) from public.audit_log',
                         tests.claims(:'viewer_id')), '0', 'a non-admin user sees no row');

select * from finish();
rollback;
