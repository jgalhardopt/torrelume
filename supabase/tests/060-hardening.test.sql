-- The state supabase/hardening/harden-supabase-admin.sql (run as supabase_admin) leaves behind. On a
-- database that was not hardened these assertions fail; so do the reach and audit-trigger-owner checks
-- in 020. Re-run the hardening script after an image upgrade or `ALTER EXTENSION pg_net UPDATE`, which
-- may hand PUBLIC its grants back.
begin;
set local search_path = tests, public, extensions;
select plan(77);

select tests.make_user('harden-admin@test.local', true) as admin_id \gset

-- 1. pg_net: only postgres (atlas_notify, the notify triggers) and supabase_functions_admin -------
select is(tests.sqlstate_as(r, $$select net.http_post('http://x.invalid')$$), '42501',
          r || ': net.http_post refused')
  from unnest(array['anon', 'authenticated', 'service_role', 'torrelume_sentinel', 'torrelume_gateway']) as r
 order by r;
select is(tests.sqlstate_as(r, $$select count(*) from net.http_request_queue$$), '42501',
          r || ': cannot read queued requests (they carry X-Torrelume-Secret)')
  from unnest(array['anon', 'authenticated', 'service_role', 'torrelume_sentinel', 'torrelume_gateway']) as r
 order by r;
select is(tests.sqlstate_as(r, $$select count(*) from net._http_response$$), '42501',
          r || ': cannot read responses')
  from unnest(array['anon', 'authenticated', 'service_role', 'torrelume_sentinel', 'torrelume_gateway']) as r
 order by r;
select is(tests.sqlstate_as('authenticated', $$select net.worker_restart()$$, tests.claims(:'admin_id')),
          '42501', 'even the admin session cannot restart the pg_net worker');
select ok(not has_schema_privilege('public', 'net', 'USAGE'), 'PUBLIC has no USAGE on schema net');
select is((select count(*)::int from pg_proc p
            where p.pronamespace = 'net'::regnamespace and has_function_privilege('public', p.oid, 'EXECUTE')),
          0, 'PUBLIC executes no net function');

-- What to check before either role gets a password.
select ok(not has_function_privilege(r, 'net.http_post(text,jsonb,jsonb,jsonb,integer)', 'execute'),
          'login gate: ' || r || ' cannot execute net.http_post')
  from unnest(array['torrelume_gateway', 'torrelume_sentinel']) as r order by r;

select ok(has_function_privilege('postgres', 'net.http_post(text,jsonb,jsonb,jsonb,integer)', 'execute')
          and has_table_privilege('postgres', 'net.http_request_queue', 'INSERT'),
          'postgres keeps pg_net (atlas_notify runs as postgres)');
select ok(has_function_privilege('supabase_functions_admin', 'net.http_post(text,jsonb,jsonb,jsonb,integer)', 'execute'),
          'supabase_functions_admin keeps pg_net (Database Webhooks)');

-- Atlas still works: with the two Vault secrets set, an urgent task queues the monitor POST.
select vault.create_secret('test-webhook-secret', 'torrelume_webhook_secret') is not null as secret_set;
select vault.create_secret('https://atlas-test.invalid/api/jarvis/monitor', 'torrelume_monitor_url') is not null as url_set;
select is(tests.sqlstate_as('service_role',
  $$insert into public.tasks (title, priority) values ('harden: urgent', 'urgent')$$), '00000',
  'server code inserts an urgent task (the Atlas insert trigger fires)');
select is((select count(*)::int from net.http_request_queue
            where url = 'https://atlas-test.invalid/api/jarvis/monitor'), 1,
          'atlas_notify queued its POST through postgres''s explicit grant');
select is((select headers ->> 'X-Torrelume-Secret' from net.http_request_queue
            where url = 'https://atlas-test.invalid/api/jarvis/monitor'), 'test-webhook-secret',
          'with the webhook secret from Vault');

-- 2. audit_log belongs to supabase_admin -------------------------------------------------------------
select is((select pg_get_userbyid(relowner)::text from pg_class where oid = 'public.audit_log'::regclass),
          'supabase_admin', 'audit_log owner: supabase_admin');
select is((select pg_get_userbyid(relowner)::text from pg_class where oid = 'public.audit_log_id_seq'::regclass),
          'supabase_admin', 'its identity sequence too');
select is((select array_agg(pg_get_userbyid(proowner)::text order by proname) from pg_proc
            where oid in ('public.audit_log_refuse_change()'::regprocedure,
                          'public.audit_log_guard_insert()'::regprocedure)),
          array['supabase_admin', 'supabase_admin'], 'both trigger functions too');
select is(concat_ws(',',
            case when has_table_privilege('postgres', 'public.audit_log', 'SELECT') then 'select' end,
            case when has_table_privilege('postgres', 'public.audit_log', 'INSERT') then 'insert' end,
            case when has_table_privilege('postgres', 'public.audit_log', 'UPDATE') then 'update' end,
            case when has_table_privilege('postgres', 'public.audit_log', 'DELETE') then 'delete' end,
            case when has_table_privilege('postgres', 'public.audit_log', 'TRUNCATE') then 'truncate' end),
          'select,insert', 'postgres holds exactly SELECT (backups) and INSERT (the definer writers)');

select matches(tests.probe_as('postgres',
  $q$create or replace function public.audit_log_refuse_change() returns trigger language plpgsql
    set search_path = '' as $f$ begin return null; end $f$ $q$), '^42501',
  'postgres cannot rewrite the trigger function');
-- A non-owner's GRANT is only a warning, so the probe checks whether the privilege took.
select unalike(tests.probe_as('postgres', $q$grant delete, update, truncate on public.audit_log to postgres;
  do $d$ begin
    if has_table_privilege('postgres', 'public.audit_log', 'DELETE')
       or has_table_privilege('postgres', 'public.audit_log', 'UPDATE')
       or has_table_privilege('postgres', 'public.audit_log', 'TRUNCATE') then
      raise exception using errcode = 'P0098', message = 'regranted';
    end if;
  end $d$ $q$), 'P0098%', 'postgres cannot grant itself DELETE/UPDATE/TRUNCATE');
select matches(tests.probe_as('postgres', $$alter table public.audit_log disable trigger audit_log_append_only$$),
          '^42501', 'postgres cannot disable the trigger');
select matches(tests.probe_as('postgres', $$drop trigger audit_log_append_only on public.audit_log$$),
          '^42501', 'postgres cannot drop the trigger');
select matches(tests.probe_as('postgres', $$alter table public.audit_log rename to audit_log_old$$),
          '^42501', 'postgres cannot rename the table away');
-- postgres owns schema public (through pg_database_owner), and a schema owner may drop anything in
-- it: the torrelume_guard event triggers refuse that for the audit log.
select matches(tests.probe_as('postgres', $$drop table public.audit_log$$), '^42501',
          'postgres (schema owner) cannot drop the table');
select matches(tests.probe_as('postgres', $$drop function public.audit_log_refuse_change() cascade$$), '^42501',
          'postgres cannot drop the trigger function (and with it the trigger)');
select matches(tests.probe_as('postgres', $$drop function public.audit_log_guard_insert() cascade$$), '^42501',
          'postgres cannot drop the insert guard');
select matches(tests.probe_as('postgres', $$drop schema public cascade$$), '^42501',
          'postgres cannot drop the schema that holds it');
select matches(tests.probe_as('postgres', $$alter schema public rename to public_old$$), '^42501',
          'postgres cannot rename the schema away');
select matches(tests.probe_as('postgres', $$drop event trigger torrelume_protect_audit_log_drop$$), '^42501',
          'postgres cannot drop the guard itself');
select is((select count(*)::int from pg_event_trigger
            where evtname in ('torrelume_protect_audit_log_drop', 'torrelume_protect_audit_log_schema')
              and evtenabled = 'A' and pg_get_userbyid(evtowner) = 'supabase_admin'), 2,
          'both guards are ENABLE ALWAYS and owned by supabase_admin');
-- Replica mode (which postgres may set) skips ENABLE ORIGIN event triggers; ALWAYS ones still fire.
select matches(tests.probe_as('postgres', $$set local session_replication_role = replica;
                                           drop table public.audit_log$$), '^42501',
               'replica mode: postgres still cannot drop the table');
select matches(tests.probe_as('postgres', $$set local session_replication_role = replica;
                                           drop function public.audit_log_guard_insert() cascade$$), '^42501',
               'replica mode: postgres still cannot drop the insert guard');
-- Indirect drops reach audit_log too: is_admin() carries its admin_read policy.
select matches(tests.probe_as('postgres', $$drop function public.is_admin() cascade$$), '^42501',
               'dropping is_admin() cascade would drop an audit_log policy: refused');
select matches(tests.probe_as('postgres', $$drop index public.audit_log_refused_idx$$), '^42501',
               'postgres cannot drop an audit_log index');

-- The two enum types the columns use: renaming a label rewrites every stored row, dropping the type
-- drops the column. supabase_admin owns them, and the guards hold even if ownership slipped back.
select is((select array_agg(pg_get_userbyid(typowner)::text order by typname) from pg_type
            where oid in ('public.audit_actor_kind'::regtype, 'public.audit_outcome'::regtype)),
          array['supabase_admin', 'supabase_admin'], 'audit_actor_kind and audit_outcome belong to supabase_admin');
select matches(tests.probe_as('postgres', $$alter type public.audit_outcome rename value 'allowed' to 'refused_too'$$),
               '^42501', 'postgres cannot rename an audit_outcome label');
select matches(tests.probe_as('postgres', $$drop type public.audit_actor_kind cascade$$), '^42501',
               'postgres cannot drop audit_actor_kind (and the column with it)');
select matches(tests.probe_as('supabase_admin', $$alter type public.audit_outcome owner to postgres;
                                                 set local session authorization postgres;
                                                 alter type public.audit_outcome rename value 'allowed' to 'refused_too'$$),
               '^42501 torrelume_guard', 'with ownership reverted, the ALTER TYPE guard still refuses');
select matches(tests.probe_as('supabase_admin', $$alter type public.audit_actor_kind owner to postgres;
                                                 set local session authorization postgres;
                                                 drop type public.audit_actor_kind cascade$$),
               '^42501 torrelume_guard', 'with ownership reverted, the drop guard still refuses');
-- Ordinary enum DDL elsewhere is untouched (probes, rolled back).
select is(tests.probe_as('postgres', $$alter type public.mandate_status rename value 'expired' to 'lapsed'$$),
          '00000', 'postgres still renames a label of another enum');
select is(tests.probe_as('postgres', $$create type public.harden_probe_kind as enum ('a');
                                      alter type public.harden_probe_kind add value 'b';
                                      drop type public.harden_probe_kind$$),
          '00000', 'postgres still creates, alters and drops its own enums');

-- 4. the self-check catches every opened state ------------------------------------------------------
select is(tests.value_as('supabase_admin', 'select torrelume_guard.check_hardening()'), 'ok',
          'check_hardening: ok on the hardened database');
select matches(tests.probe_as('supabase_admin', o.sql || '; select torrelume_guard.check_hardening()'),
               '^42501 hardening:', 'check_hardening fails when ' || o.label)
  from (values
    ('the drop guard is ENABLE REPLICA', 'alter event trigger torrelume_protect_audit_log_drop enable replica'),
    ('the drop guard is ENABLE (origin)', 'alter event trigger torrelume_protect_audit_log_drop enable'),
    ('the schema guard is disabled', 'alter event trigger torrelume_protect_audit_log_schema disable'),
    ('the append-only trigger is plain ENABLE', 'alter table public.audit_log enable trigger audit_log_append_only'),
    ('the insert guard is disabled', 'alter table public.audit_log disable trigger audit_log_guard_insert'),
    ('INSERT is granted to service_role', 'grant insert on public.audit_log to service_role'),
    ('UPDATE is granted to postgres', 'grant update on public.audit_log to postgres'),
    ('a column INSERT is granted to authenticated', 'grant insert (reason) on public.audit_log to authenticated'),
    ('the trigger function belongs to postgres again', 'alter function public.audit_log_refuse_change() owner to postgres'),
    ('the table belongs to postgres again', 'alter table public.audit_log owner to postgres'),
    ('an enum type belongs to postgres again', 'alter type public.audit_outcome owner to postgres'),
    ('PUBLIC may execute net.http_post', 'grant execute on function net.http_post(text,jsonb,jsonb,jsonb,integer) to public'),
    ('PUBLIC has USAGE on net', 'grant usage on schema net to public'),
    ('the gateway may read the request queue', 'grant select on net.http_request_queue to torrelume_gateway'),
    ('anon may run append_audit (default ACL after a restore)',
     'grant execute on function public.append_audit(public.audit_actor_kind,text,public.audit_outcome,text,uuid,uuid,text,uuid,text,text,inet,jsonb) to anon'),
    ('service_role may insert api_keys', 'grant insert on public.api_keys to service_role')
  ) as o(label, sql)
 order by o.label;
select is(tests.sqlstate_as('postgres', $$create table public.harden_probe (id int); drop table public.harden_probe$$),
          '00000', 'ordinary DDL by postgres (migrations) is untouched');
select matches(tests.probe_as('postgres', $$delete from public.audit_log$$), '^42501', 'postgres cannot delete rows');

-- 3. no forged rows ----------------------------------------------------------------------------------
select matches(tests.probe_as('postgres',
  $$insert into public.audit_log (occurred_at, actor_kind, action, outcome)
    values ('2020-01-01', 'sentinel', 'mandate.paused', 'allowed')$$),
  '^42501 audit_log: occurred_at', 'a backdated row is refused');
select matches(tests.probe_as('postgres',
  $$insert into public.audit_log (occurred_at, actor_kind, action, outcome)
    values (now() + interval '1 hour', 'system', 'test.future', 'allowed')$$),
  '^42501 audit_log: occurred_at', 'a future-dated row is refused');
select matches(tests.probe_as('postgres',
  $$insert into public.audit_log (id, actor_kind, action, outcome) overriding system value
    values (999999999, 'system', 'test.forged', 'allowed')$$),
  '^42501 audit_log: id', 'an id above the identity sequence is refused');
select set_config('session_replication_role', 'replica', true) as replica;
select matches(tests.probe_as('postgres',
  $$insert into public.audit_log (occurred_at, actor_kind, action, outcome)
    values ('2020-01-01', 'sentinel', 'mandate.paused', 'allowed')$$),
  '^42501 audit_log: occurred_at', 'replica mode does not skip the insert guard');
select set_config('session_replication_role', 'origin', true) as origin;
select is((select tgenabled::text from pg_trigger
            where tgrelid = 'public.audit_log'::regclass and tgname = 'audit_log_guard_insert'),
          'A', 'audit_log_guard_insert is ENABLE ALWAYS');

select is(tests.sqlstate_as('service_role', $$select public.append_audit('system', 'test.after_harden', 'allowed')$$),
          '00000', 'append_audit still writes after hardening');

select * from finish();
rollback;
