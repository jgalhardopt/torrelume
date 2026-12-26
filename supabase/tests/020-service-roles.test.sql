-- The sentinel can pause and revoke, never grant (ADR-0021 D4); the gateway can only append usage and
-- read spend. Neither can insert or activate a mandate or mint a key.
begin;
set local search_path = tests, public, extensions;
select plan(57);

select tests.make_user('roles-admin@test.local', true) as admin_id \gset
select tests.make_agent('test-roles') as agent_id \gset
select tests.make_project('test-roles-a') as project_id \gset
select tests.make_mandate(:'agent_id', array[:'project_id']::uuid[], '{project.read,phase.write}') as mandate_id \gset
select tests.mint(:'mandate_id', :'admin_id') as key \gset
insert into public.mandates (agent_id, role, meter, allowed_models, capabilities)
values (:'agent_id', 'mac_sessions', 'subscription', '{claude-opus-5-5}', '{project.read}')
returning id as sub_mandate_id \gset

-- 1. the roles themselves -------------------------------------------------------------------------
-- The migrations create both NOLOGIN. An installed database may since have given each a login from a
-- secret (a SCRAM verifier, 5 connections), so either state passes, nothing else.
select ok((select not rolcanlogin or (rolpassword like 'SCRAM-SHA-256$%' and rolconnlimit = 5)
             from pg_authid where rolname = 'torrelume_sentinel'),
          'torrelume_sentinel is NOLOGIN (the login is set later from a secret), or has a SCRAM login with 5 connections');
select ok((select not rolcanlogin or (rolpassword like 'SCRAM-SHA-256$%' and rolconnlimit = 5)
             from pg_authid where rolname = 'torrelume_gateway'),
          'torrelume_gateway is NOLOGIN, or has a SCRAM login with 5 connections');
select is((select count(*)::int from pg_roles
            where rolname in ('torrelume_sentinel', 'torrelume_gateway')
              and (rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls)), 0,
          'neither role is superuser, createrole, createdb, replication or bypassrls');
select is((select count(*)::int from pg_auth_members m join pg_roles r on r.oid = m.member
            where r.rolname in ('torrelume_sentinel', 'torrelume_gateway')), 0,
          'neither role is a member of any other role');
select ok(not pg_has_role('authenticator', 'torrelume_sentinel', 'member')
          and not pg_has_role('authenticator', 'torrelume_gateway', 'member'),
          'PostgREST (authenticator) cannot switch to either role');
select is((select count(*)::int from pg_class c join pg_roles r on r.oid = c.relowner
            where r.rolname in ('torrelume_sentinel', 'torrelume_gateway')), 0, 'neither role owns anything');

-- Exactly what each role may execute, in every schema it can reach (net included: pg_net must not be
-- one of them, see supabase/hardening/harden-supabase-admin.sql). pg_trgm's text functions in public
-- are the only PUBLIC-executable extension members and are harmless, so they are left out.
create temp table reach (role text, fn text) on commit drop;
insert into reach
select r, n.nspname || '.' || p.proname
  from unnest(array['torrelume_sentinel', 'torrelume_gateway']) as r, pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
 where n.nspname not in ('pg_catalog', 'information_schema')
   and has_schema_privilege(r, n.oid, 'USAGE')
   and has_function_privilege(r, p.oid, 'EXECUTE')
   and not exists (select 1 from pg_depend d join pg_extension e on e.oid = d.refobjid
                    where d.objid = p.oid and d.deptype = 'e' and e.extname = 'pg_trgm');
-- 051: + sentinel_heartbeat, sentinel_mark_notified; record_usage revoked from the sentinel (it never
-- writes the ledger); the gateway role gains gateway_key_context and ledger_heartbeat.
-- + torrelume_guard.check_hardening() from the hardening script (the hardening rule's verdict, read-only).
select is((select array_agg(fn order by fn) from reach where role = 'torrelume_sentinel'),
  array(select fn from unnest(array['torrelume_guard.check_hardening', 'public.mandate_spend', 'public.sentinel_heartbeat',
        'public.sentinel_mark_notified', 'public.sentinel_pause_mandate', 'public.sentinel_revoke_mandate']) as fn order by fn),
  'torrelume_sentinel executes exactly check_hardening, mandate_spend, sentinel_heartbeat/mark_notified/pause/revoke (no record_usage, no net.*)');
select is((select array_agg(fn order by fn) from reach where role = 'torrelume_gateway'),
  array['public.gateway_key_context', 'public.ledger_heartbeat', 'public.mandate_spend', 'public.record_usage'],
  'torrelume_gateway executes exactly gateway_key_context, ledger_heartbeat, mandate_spend, record_usage (no net.*)');
select is((select array_agg(distinct n.nspname::text order by n.nspname::text) from pg_namespace n
            where has_schema_privilege('torrelume_gateway', n.oid, 'USAGE')
              and n.nspname not in ('pg_catalog', 'information_schema')
              and n.nspname !~ '^pg_(temp|toast_temp)_'),
          array['public'], 'the gateway reaches no schema but public');

-- The trigger that makes audit_log append-only: owned by supabase_admin (postgres cannot rewrite it)
-- and still the body that raises. The sentinel's drift rule checks the same three things.
select is((select format('%s|%s|%s', pg_get_userbyid(p.proowner), p.prosecdef,
                         p.prosrc ~ 'raise exception ''audit_log is append-only' and p.prosrc !~* 'return')
             from pg_proc p where p.oid = 'public.audit_log_refuse_change()'::regprocedure),
          'supabase_admin|f|t', 'audit_log_refuse_change: owner supabase_admin, body only raises');
select is((select pg_get_userbyid(relowner)::text from pg_class where oid = 'public.audit_log'::regclass),
          'supabase_admin', 'supabase_admin owns audit_log');

-- Exactly which public tables each role can touch, and how.
select is(
  (select array_agg(c.relname::text || ':' ||
            concat_ws(',',
              case when has_table_privilege('torrelume_sentinel', c.oid, 'SELECT') then 'select' end,
              case when has_table_privilege('torrelume_sentinel', c.oid, 'INSERT')
                     or has_any_column_privilege('torrelume_sentinel', c.oid, 'INSERT') then 'insert' end,
              case when has_table_privilege('torrelume_sentinel', c.oid, 'UPDATE')
                     or has_any_column_privilege('torrelume_sentinel', c.oid, 'UPDATE') then 'update' end,
              case when has_table_privilege('torrelume_sentinel', c.oid, 'DELETE') then 'delete' end,
              case when has_table_privilege('torrelume_sentinel', c.oid, 'TRUNCATE') then 'truncate' end)
            order by c.relname)
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p')
      and has_any_column_privilege('torrelume_sentinel', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')),
  array['audit_log:select', 'mandates:select', 'sentinel_events:select,insert',
        'service_heartbeats:select', 'usage_ledger:select'],
  'torrelume_sentinel: reads audit_log, mandates, service_heartbeats, usage_ledger; reads and inserts sentinel_events; nothing else');
select is(
  (select count(*)::int
     from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'p')
      and has_any_column_privilege('torrelume_gateway', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')),
  0, 'torrelume_gateway touches no table directly');

-- 2. the sentinel cannot grant ------------------------------------------------------------------------
select is(tests.sqlstate_as('torrelume_sentinel', format(
  $$insert into public.mandates (agent_id, project_ids, capabilities) values (%L, %L, '{task.write}')$$,
  :'agent_id', array[:'project_id']::uuid[])), '42501', 'sentinel: INSERT a mandate refused');
select is(tests.sqlstate_as('torrelume_sentinel',
  $$update public.mandates set status = 'active'$$), '42501', 'sentinel: UPDATE mandates (activate) refused');
select is(tests.sqlstate_as('torrelume_sentinel', format(
  $$update public.mandates set capabilities = '{project.read,task.write,phase.write}' where id = %L$$,
  :'mandate_id')), '42501', 'sentinel: widen a mandate refused');
select is(tests.sqlstate_as('torrelume_sentinel', $$delete from public.mandates$$), '42501',
          'sentinel: DELETE mandates refused');
select is(tests.sqlstate_as('torrelume_sentinel', format(
  $$select set_config('torrelume.actor_kind', 'sentinel', true), (select count(*) from (
      select 1 from public.mandates where id = %L for update) x)$$, :'mandate_id')), '42501',
  'sentinel: setting the actor GUC does not open a write path');
select is(tests.sqlstate_as(r, format($$update public.mandates set status = 'active' where id = %L$$, :'mandate_id')),
          '42501', r || ': UPDATE mandates refused')
  from unnest(array['torrelume_gateway', 'service_role', 'anon']) as r order by r;
select is(tests.sqlstate_as('torrelume_sentinel', format('select public.mint_mandate_key(%L)', :'mandate_id')),
          '42501', 'sentinel: mint_mandate_key refused');
select is(tests.sqlstate_as('torrelume_sentinel',
  $$insert into public.api_keys (name, key_hash, key_prefix) values ('x', repeat('a', 64), 'gsk_aaaa')$$),
  '42501', 'sentinel: INSERT an api key refused');
select is(tests.sqlstate_as('torrelume_sentinel', $$update public.api_keys set revoked_at = null$$),
          '42501', 'sentinel: un-revoke api keys refused');
select is(tests.sqlstate_as('torrelume_sentinel', $$select 1 from public.api_keys limit 1$$),
          '42501', 'sentinel: cannot read api_keys');
select is(tests.sqlstate_as('torrelume_sentinel', $$update public.mandate_templates set capabilities = '{}'$$),
          '42501', 'sentinel: cannot change templates');
select is(tests.sqlstate_as('torrelume_sentinel', $$select 1 from public.projects limit 1$$),
          '42501', 'sentinel: cannot read projects');
select is(tests.sqlstate_as('torrelume_sentinel', $$select 1 from public.tasks limit 1$$),
          '42501', 'sentinel: cannot read tasks');
select is(tests.sqlstate_as('torrelume_sentinel',
  $$select public.append_audit('sentinel', 'test.x', 'allowed')$$), '42501', 'sentinel: append_audit refused');
select is(tests.sqlstate_as('torrelume_sentinel', format(
  $$select public.agent_set_phase(%L, %L, 'build')$$, tests.sha256(:'key'), :'project_id')),
  '42501', 'sentinel: agent_set_phase refused');
select is(tests.sqlstate_as('torrelume_sentinel', $$select public.expire_mandates()$$), '42501',
          'sentinel: expire_mandates refused');

-- 3. what the sentinel may do ---------------------------------------------------------------------------
select cmp_ok(tests.value_as('torrelume_sentinel', 'select count(*) from public.mandates')::int, '>=', 1,
              'sentinel reads mandates');
select is(tests.sqlstate_as('torrelume_sentinel', format(
  $$insert into public.sentinel_events (rule, severity, subject_mandate_id, detail)
    values ('test.rule', 'alert', %L, '{"n": 3}')$$, :'mandate_id')), '00000', 'sentinel inserts an event');
select is(tests.sqlstate_as('torrelume_sentinel',
  $$insert into public.sentinel_events (rule, severity, resolved_at) values ('test.rule', 'digest', now())$$),
  '42501', 'sentinel cannot resolve events (resolved_at is the owner''s)');
select is(tests.sqlstate_as('torrelume_sentinel', $$update public.sentinel_events set severity = 'digest'$$),
          '42501', 'sentinel cannot rewrite events');
select is(tests.sqlstate_as('torrelume_sentinel', $$delete from public.sentinel_events$$), '42501',
          'sentinel cannot delete events');
select is(tests.sqlstate_as('torrelume_sentinel', format(
  $$select public.sentinel_pause_mandate(%L, '  ')$$, :'mandate_id')), '22023', 'a pause needs a reason');

select is(tests.value_as('torrelume_sentinel', format(
  $$select public.sentinel_pause_mandate(%L, 'spend 100 %% of day budget') ->> 'changed'$$, :'mandate_id')),
  'true', 'sentinel pauses an active mandate');
select is((select status::text || '/' || paused_reason from public.mandates where id = :'mandate_id'),
          'paused/spend 100 % of day budget', 'the mandate is paused with the reason');
select is((select actor_kind::text || ' ' || action || ' ' || reason from public.audit_log
            where resource = 'mandate:' || :'mandate_id' and action = 'mandate.paused'),
          'sentinel mandate.paused spend 100 % of day budget', 'the pause is audited as the sentinel');
select is(tests.value_as('torrelume_sentinel', format(
  $$select public.sentinel_pause_mandate(%L, 'again') ->> 'changed'$$, :'mandate_id')),
  'false', 'pausing a paused mandate changes nothing');

select is(tests.value_as('torrelume_sentinel', format(
  $$select public.sentinel_revoke_mandate(%L, 'out-of-mandate x3 in 10 min')::text$$, :'mandate_id'))::jsonb
          - 'mandate_id',
          '{"changed": true, "status": "revoked"}'::jsonb, 'sentinel revokes the mandate');
select ok((select bool_and(revoked_at is not null) from public.api_keys where mandate_id = :'mandate_id'),
          'revoking the mandate revoked its keys');
select is(tests.value_as('torrelume_sentinel', format(
  $$select public.sentinel_pause_mandate(%L, 'late') ->> 'status'$$, :'mandate_id')),
  'revoked', 'a revoked mandate cannot be paused back');
select is(tests.sqlstate_as('authenticated', format(
  $$update public.mandates set status = 'active' where id = %L$$, :'mandate_id'), tests.claims(:'admin_id')),
  '23514', 'not even the admin can re-activate a revoked mandate');

-- The levers are the sentinel's alone.
select is(tests.sqlstate_as('service_role', format(
  $$select public.sentinel_pause_mandate(%L, 'x')$$, :'mandate_id')), '42501', 'service_role cannot pause');
select is(tests.sqlstate_as('authenticated', format(
  $$select public.sentinel_revoke_mandate(%L, 'x')$$, :'mandate_id'), tests.claims(:'admin_id')),
  '42501', 'the admin session cannot call the sentinel levers');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.sentinel_pause_mandate(%L, 'x')$$, :'mandate_id')), '42501', 'the gateway cannot pause');

-- 4. usage ----------------------------------------------------------------------------------------------
select is(tests.value_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_model => 'deepseek-flash',
           p_input_tokens => 1200, p_output_tokens => 300, p_cost_eur => 0.0021) ->> 'duplicate'$$,
  :'mandate_id')), 'false', 'the gateway records a call');
select is(tests.sqlstate_as('torrelume_sentinel', format(
  $$select public.record_usage('otel', 'subscription', 'anthropic', p_mandate_id => %L,
           p_model => 'claude-opus-5-5', p_output_tokens => 900)$$,
  :'sub_mandate_id')), '42501', 'the sentinel cannot write the ledger at all');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('otel', 'subscription', 'anthropic', p_mandate_id => %L)$$, :'sub_mandate_id')),
  '42501', 'the gateway cannot write the sentinel''s sources');
select is(tests.sqlstate_as('torrelume_sentinel', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_external_id => 'call-42')$$,
  :'mandate_id')), '42501', 'the sentinel cannot write (or pre-claim) gateway rows');
select is(tests.sqlstate_as('postgres', $$select public.record_usage('gateway', 'api', 'deepseek')$$), '42501',
          'a postgres session cannot write the ledger either (source is bound to the login)');
select is(tests.sqlstate_as('service_role',
  $$select public.record_usage('gateway', 'api', 'deepseek')$$), '42501',
  'service_role cannot write the ledger (gateway and sentinel only)');
select is(tests.sqlstate_as('torrelume_gateway', $$select 1 from public.usage_ledger limit 1$$), '42501',
          'the gateway cannot read the ledger directly');
select is(tests.value_as('torrelume_gateway', format($$select public.mandate_spend(%L, 'day')$$, :'mandate_id')),
          '0.00210000', 'the gateway reads the day spend (8 decimals)');
select is(tests.value_as('torrelume_sentinel', 'select count(*) from public.usage_ledger where agent_id = '
                         || quote_literal(:'agent_id')),
          '1', 'the sentinel reads the ledger');

select * from finish();
rollback;
