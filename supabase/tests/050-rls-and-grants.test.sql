-- RLS and grants on everything 037–042 added: anon and non-admin users see nothing, the admin reads
-- everything, writes go through RPCs, every function is definer with an empty search_path and
-- executable by exactly who needs it.
begin;
set local search_path = tests, public, extensions;
select plan(46);

select tests.make_user('rls-admin@test.local', true) as admin_id \gset
select tests.make_user('rls-viewer@test.local', false) as viewer_id \gset
select tests.make_agent('test-rls') as agent_id \gset
select tests.make_project('test-rls-a') as proj \gset
select tests.make_mandate(:'agent_id', array[:'proj']::uuid[], '{phase.write}') as mandate \gset

-- One row in every new table, so "sees nothing" is not just "there is nothing".
select tests.value_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_cost_eur => 0.01)::text$$,
  :'mandate')) as u \gset
select tests.value_as('torrelume_sentinel', format(
  $$insert into public.sentinel_events (rule, severity, subject_mandate_id) values ('test.rls', 'digest', %L)
    returning id::text$$, :'mandate')) as e \gset
insert into public.reports (project_id, title, body_md, author_kind) values (:'proj', 'Report', '# hi', 'owner');
update public.projects set phase = 'discovery' where id = :'proj';

create temp table new_tables (name text primary key) on commit drop;
insert into new_tables values ('mandates'), ('mandate_templates'), ('usage_ledger'), ('audit_log'),
                              ('sentinel_events'), ('reports'), ('project_phase_history');

-- 1. RLS on, nothing for anon --------------------------------------------------------------------------
select is((select count(*)::int from pg_class c join new_tables t on t.name = c.relname
            where c.relnamespace = 'public'::regnamespace and c.relrowsecurity), 7, 'RLS is on for all 7 tables');
select is((select count(*)::int from pg_class c join new_tables t on t.name = c.relname
            where c.relnamespace = 'public'::regnamespace
              and has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')), 0,
          'anon holds no privilege on any of them');
select is((select count(*)::int from pg_class c join new_tables t on t.name = c.relname
            where c.relnamespace = 'public'::regnamespace
              and (has_table_privilege('public', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')
                   or has_any_column_privilege('public', c.oid, 'SELECT,INSERT,UPDATE'))), 0,
          'PUBLIC holds no privilege on any of them');

select is(tests.sqlstate_as('anon', format('select 1 from public.%I limit 1', t.name)), '42501',
          'anon: ' || t.name || ' refused')
  from new_tables t order by t.name;

-- 2. a non-admin signed-in user sees zero rows, the admin sees them ----------------------------------------
select is(tests.value_as('authenticated', format('select count(*) from public.%I', t.name),
                         tests.claims(:'viewer_id')), '0', 'non-admin: ' || t.name || ' is empty')
  from new_tables t order by t.name;
select cmp_ok(tests.value_as('authenticated', format('select count(*) from public.%I', t.name),
                             tests.claims(:'admin_id'))::int, '>', 0, 'admin: reads ' || t.name)
  from new_tables t order by t.name;

-- A non-admin cannot write where the admin may.
select is(tests.sqlstate_as('authenticated',
  format($$insert into public.reports (project_id, title, body_md, author_kind) values (%L, 'x', 'y', 'owner')$$, :'proj'),
  tests.claims(:'viewer_id')), '42501', 'non-admin: cannot add a report');
select is(tests.value_as('authenticated',
  $$with u as (update public.mandate_templates set label = 'x' returning 1) select count(*) from u$$,
  tests.claims(:'viewer_id')), '0', 'non-admin: a template update reaches no row');
select is(tests.value_as('authenticated', format(
  $$with u as (update public.sentinel_events set resolved_at = now() where id = %s returning 1) select count(*) from u$$,
  :'e'), tests.claims(:'viewer_id')), '0', 'non-admin: cannot resolve an event');
select is(tests.value_as('authenticated', format(
  $$with u as (update public.sentinel_events set resolved_at = now() where id = %s returning 1) select count(*) from u$$,
  :'e'), tests.claims(:'admin_id')), '1', 'admin: resolves an event');
select is(tests.sqlstate_as('authenticated', format(
  $$update public.sentinel_events set severity = 'critical' where id = %s$$, :'e'), tests.claims(:'admin_id')),
  '42501', 'admin: resolving is the only change to an event');

-- 3. writes from server code and the admin session are narrow ------------------------------------------------
select is(
  (select array_agg(t.name order by t.name) from new_tables t
    where has_table_privilege('service_role', 'public.' || t.name, 'INSERT,UPDATE,DELETE,TRUNCATE')
       or has_any_column_privilege('service_role', 'public.' || t.name, 'INSERT,UPDATE')),
  null, 'service_role writes none of the new tables directly');
select ok((select bool_and(has_table_privilege('service_role', 'public.' || t.name, 'SELECT')) from new_tables t),
          'service_role reads all of them');
select ok(not has_table_privilege('authenticated', 'public.mandates', 'DELETE'),
          'authenticated cannot DELETE mandates');
select ok(not has_table_privilege('authenticated', 'public.usage_ledger', 'INSERT,UPDATE,DELETE,TRUNCATE')
          and not has_table_privilege('authenticated', 'public.audit_log', 'INSERT,UPDATE,DELETE,TRUNCATE')
          and not has_table_privilege('authenticated', 'public.project_phase_history', 'INSERT,UPDATE,DELETE,TRUNCATE'),
          'authenticated cannot write the ledger, the audit log or the phase history');
select is((select count(*)::int from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind = 'S'
              and c.relname in ('usage_ledger_id_seq', 'audit_log_id_seq', 'sentinel_events_id_seq',
                                'project_phase_history_id_seq')
              and (has_sequence_privilege('anon', c.oid, 'USAGE,SELECT,UPDATE')
                   or has_sequence_privilege('authenticated', c.oid, 'USAGE,SELECT,UPDATE'))), 0,
          'no anon/authenticated privilege on the new sequences');

-- 4. functions -----------------------------------------------------------------------------------------------
create temp table new_rpcs (sig regprocedure primary key) on commit drop;
insert into new_rpcs values
  ('public.mandate_authorize(text, public.mandate_capability, uuid)'),
  ('public.mint_mandate_key(uuid, text)'),
  ('public.record_usage(public.usage_source, public.usage_meter, text, uuid, uuid, uuid, text, bigint, bigint, bigint, numeric, integer, public.usage_outcome, numeric, numeric, timestamptz, text, timestamptz)'),
  ('public.append_audit(public.audit_actor_kind, text, public.audit_outcome, text, uuid, uuid, text, uuid, text, text, inet, jsonb)'),
  ('public.sentinel_pause_mandate(uuid, text)'),
  ('public.sentinel_revoke_mandate(uuid, text)'),
  ('public.agent_set_phase(text, uuid, public.project_phase, text, text, text)'),
  ('public.mandate_spend(uuid, text)'),
  ('public.expire_mandates()');
create temp table new_trigger_fns (sig regprocedure primary key) on commit drop;
insert into new_trigger_fns values
  ('public.audit_log_refuse_change()'), ('public.mandates_before_write()'), ('public.mandates_after_write()'),
  ('public.projects_phase_stamp()'), ('public.projects_phase_history()');

select is((select count(*)::int from new_rpcs r join pg_proc p on p.oid = r.sig
            where p.prosecdef and p.proconfig = array['search_path=""']), 9,
          'all 9 RPCs are security definer with search_path = ''''');
select is((select count(*)::int from new_trigger_fns r join pg_proc p on p.oid = r.sig
            where p.proconfig = array['search_path=""']), 5, 'all 5 trigger functions pin search_path = ''''');
select is((select count(*)::int from (select sig from new_rpcs union all select sig from new_trigger_fns) f
            where has_function_privilege('public', f.sig, 'EXECUTE')
               or has_function_privilege('anon', f.sig, 'EXECUTE')), 0,
          'neither PUBLIC nor anon can execute any of them');
select is((select array_agg(p.proname::text order by p.proname)
             from (select sig from new_rpcs union all select sig from new_trigger_fns) f
             join pg_proc p on p.oid = f.sig
            where has_function_privilege('authenticated', f.sig, 'EXECUTE')),
          array['mint_mandate_key'], 'authenticated executes only mint_mandate_key (which checks is_admin)');
select is((select array_agg(p.proname::text order by p.proname)
             from (select sig from new_rpcs union all select sig from new_trigger_fns) f
             join pg_proc p on p.oid = f.sig
            where has_function_privilege('service_role', f.sig, 'EXECUTE')),
          array['agent_set_phase', 'append_audit', 'expire_mandates', 'mandate_spend'],
          'service_role executes agent_set_phase, append_audit, expire_mandates, mandate_spend');
select is((select count(*)::int from new_rpcs r
            where has_function_privilege('torrelume_sentinel', r.sig, 'EXECUTE')
              and r.sig::text like 'public.mandate_authorize%'), 0, 'mandate_authorize is internal');

-- No public function anywhere is callable by anon (the 000012 rule, checked across the schema).
select is((select array_agg(p.proname::text order by p.proname) from pg_proc p
            where p.pronamespace = 'public'::regnamespace
              and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
              and has_function_privilege('anon', p.oid, 'EXECUTE')), null,
          'anon executes no function in public');

-- 5. reports ------------------------------------------------------------------------------------------------------
select is(tests.sqlstate_as('authenticated', format(
  $$insert into public.reports (project_id, title, body_md, author_kind) values (%L, 'Big', repeat('x', 200001), 'owner')$$,
  :'proj'), tests.claims(:'admin_id')), '23514', 'a report body over 200 000 characters is refused');
select is(tests.sqlstate_as('authenticated', format(
  $$insert into public.reports (project_id, title, body_md, author_kind) values (%L, 'Max', repeat('x', 200000), 'owner')$$,
  :'proj'), tests.claims(:'admin_id')), '00000', 'exactly 200 000 characters is accepted');
insert into public.reports (project_id, title, body_md, author_kind) values (:'proj', 'v1', 'one', 'owner');
select is(tests.sqlstate_as('authenticated', format(
  $$update public.reports set superseded_by = id where project_id = %L and title = 'v1'$$, :'proj'),
  tests.claims(:'admin_id')), '23514', 'a report cannot supersede itself');
select is(tests.sqlstate_as('authenticated', format(
  $$insert into public.reports (project_id, title, body_md, author_kind, author_agent_id) values (%L, 'x', 'y', 'owner', %L)$$,
  :'proj', :'agent_id'), tests.claims(:'admin_id')), '23514', 'a report by the owner names no agent');
select is(tests.sqlstate_as('authenticated', format(
  $$insert into public.reports (project_id, title, body_md, author_kind, series_id, version)
    select project_id, title, body_md, author_kind, series_id, version from public.reports where project_id = %L and title = 'Report'$$,
  :'proj'), tests.claims(:'admin_id')), '23505', 'one row per (series, version)');

select * from finish();
rollback;
