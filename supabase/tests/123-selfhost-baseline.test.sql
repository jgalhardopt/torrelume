-- Migration 20261226000101: atlas_notify without a default address, set_atlas_webhook, promote_admin on
-- confirmed accounts only, explicit grants, default privileges, jobs and buckets.
begin;
set local search_path = tests, public, extensions;
select plan(61);

-- The database may be a copy of a configured one.
delete from vault.secrets where name in ('torrelume_webhook_secret', 'torrelume_monitor_url');
delete from net.http_request_queue;

select coalesce(max(id), 0) as last_audit from public.audit_log \gset

create function tests.queued() returns integer language sql as $$ select count(*)::int from net.http_request_queue $$;
create function tests.urgent(p_title text) returns text language sql as $$
  select tests.sqlstate_as('service_role',
    format('insert into public.tasks (title, priority) values (%L, ''urgent'')', p_title)) $$;

-- 1. set_atlas_webhook: who and what -----------------------------------------------------------------
select is(tests.sqlstate_as(r, $$select public.set_atlas_webhook('0123456789abcdef', null)$$), '42501',
          'set_atlas_webhook: refused for ' || r)
  from unnest(array['anon', 'authenticated', 'torrelume_sentinel', 'torrelume_gateway']) r order by r;
select is(tests.sqlstate_as('service_role', format('select public.set_atlas_webhook(%L, null)', bad)), '22023',
          'set_atlas_webhook: refuses a secret that is ' || why)
  from (values ('short', 'too short'), ('0123456789 abcdef0', 'spaced'), (repeat('x', 513), 'too long')) v (bad, why)
 order by why;
select is(tests.sqlstate_as('service_role', format('select public.set_atlas_webhook(''0123456789abcdef'', %L)', bad)), '22023',
          'set_atlas_webhook: refuses the address ' || bad)
  from unnest(array['app.example/api/jarvis/monitor', 'ftp://app.example/api/jarvis/monitor',
                    'https://user@app.example/api/jarvis/monitor', 'https://app.example', 'https://app.example/collect',
                    'https://app.example/api/jarvis/monitor/x', 'https://app.example/api/jarvis/monitor?to=x',
                    'https://evil.example/?/api/jarvis/monitor']) bad
 order by bad;

-- 2. atlas_notify: nothing leaves unless both values are set -------------------------------------------
select is(tests.urgent('no vault values'), '00000', 'an urgent task is stored without any Vault value');
select is(tests.queued(), 0, 'and nothing is sent');

select is(tests.value_as('service_role', $$select public.set_atlas_webhook('0123456789abcdef-one', null)$$)::jsonb,
          '{"secret_set": true, "monitor_url": null}'::jsonb, 'set_atlas_webhook: the secret alone, and it is not returned');
select is(tests.urgent('secret only'), '00000', 'an urgent task is stored with only the secret set');
select is(tests.queued(), 0, 'secret set, address not set: nothing is sent (there is no default address)');


-- The stored secret goes to the address, so an address may not move without a new secret.
select is(tests.sqlstate_as('service_role', $$select public.set_atlas_webhook(null, 'https://app.example/api/jarvis/monitor')$$),
          '42501', 'a first address without a secret in the same call is refused');
select is(tests.value_as('service_role',
            $$select public.set_atlas_webhook('0123456789abcdef-two', ' HTTP://App:3000/api/jarvis/monitor ')$$)::jsonb,
          '{"secret_set": true, "monitor_url": "http://app:3000/api/jarvis/monitor"}'::jsonb,
          'both together are stored, the address normalised');
select is(tests.urgent('both'), '00000', 'an urgent task is stored with both set');
select is((select array_agg(url || ' ' || (headers ->> 'X-Torrelume-Secret')) from net.http_request_queue),
          array['http://app:3000/api/jarvis/monitor 0123456789abcdef-two'], 'one request, to that address, with that secret');
select is(tests.sqlstate_as('service_role', $$select public.set_atlas_webhook(null, 'https://evil.example/api/jarvis/monitor')$$),
          '42501', 'another origin without a new secret is refused');
select is(tests.sqlstate_as('service_role', $$select public.set_atlas_webhook(null, 'https://app:3000/api/jarvis/monitor')$$),
          '42501', 'so is another scheme');
select is((select decrypted_secret from vault.decrypted_secrets where name = 'torrelume_monitor_url'),
          'http://app:3000/api/jarvis/monitor', 'and the address stays');
select is(tests.value_as('service_role', $$select public.set_atlas_webhook('0123456789abcdef-three', null)$$)::jsonb ->> 'monitor_url',
          'http://app:3000/api/jarvis/monitor', 'a new secret alone keeps the address');
select is(tests.value_as('service_role',
            $$select public.set_atlas_webhook('0123456789abcdef-four', 'http://app:3000/api/jarvis/monitor')$$)::jsonb ->> 'monitor_url',
          'http://app:3000/api/jarvis/monitor', 'and so does a new secret with the same address');
select is((select decrypted_secret from vault.decrypted_secrets where name = 'torrelume_webhook_secret'),
          '0123456789abcdef-four', 'the last secret is the stored one');
select is((select count(*)::int from vault.secrets where name in ('torrelume_webhook_secret', 'torrelume_monitor_url')), 2,
          'values are updated in place, never doubled');
select is(tests.sqlstate_as('service_role',
            $$select public.set_atlas_webhook('0123456789abcdef-four', 'http://app:3000/api/jarvis/monitor')$$), '00000',
          'the same values again are accepted');

select is(tests.value_as('service_role', $$select public.set_atlas_webhook(null, '')$$)::jsonb ->> 'monitor_url', null,
          'an empty address removes it');
select is(tests.sqlstate_as('service_role', $$select public.set_atlas_webhook(null, 'https://evil.example/api/jarvis/monitor')$$),
          '42501', 'removing the address first is no way around the secret');

select is((select array_agg(concat_ws(' ', actor_kind, metadata ->> 'secret_changed', metadata ->> 'address_changed',
                                      coalesce(metadata ->> 'to', '-')) order by id)
             from public.audit_log where action = 'atlas_webhook.changed' and id > :last_audit),
          array['system true false -', 'system true true http://app:3000/api/jarvis/monitor',
                'system true false http://app:3000/api/jarvis/monitor', 'system true false http://app:3000/api/jarvis/monitor',
                'system false true -'],
          'one audit row per change, none for a refusal or for the same values');
select is((select count(*)::int from public.audit_log where id > :last_audit and metadata::text like '%0123456789abcdef%'), 0,
          'and no row holds a secret');
delete from net.http_request_queue;
select is(tests.urgent('switched off'), '00000', 'an urgent task is stored after switching off');
select is(tests.queued(), 0, 'and nothing is sent');

-- A failed send: the write survives and the log line carries no task text.
select unalike(pg_get_functiondef('public.atlas_notify(jsonb)'::regprocedure), '%raise warning%payload,%',
               'atlas_notify never logs the payload');
select unalike(pg_get_functiondef('public.atlas_notify(jsonb)'::regprocedure), '%sqlerrm%',
               'nor the error text, which may quote it');
select unalike(pg_get_functiondef('public.atlas_notify(jsonb)'::regprocedure), '%://%', 'and names no address');
select is(has_function_privilege('service_role', 'public.atlas_notify(jsonb)', 'execute'), false,
          'atlas_notify runs from the triggers only');

-- 3. promote_admin -------------------------------------------------------------------------------------
select tests.make_user('squatter@test.local', false) as squatter \gset
select tests.make_user('owner@test.local', false) as owner \gset
update auth.users set email_confirmed_at = now() where id = :'owner';

select is(tests.sqlstate_as(r, format('select public.promote_admin(%L::uuid)', :'owner')), '42501', 'promote by id: refused for ' || r)
  from unnest(array['anon', 'authenticated']) r order by r;
select is(tests.sqlstate_as('service_role', format('select public.promote_admin(%L::uuid)', :'squatter')), '42501',
          'an account with an unconfirmed address is refused by id');
select is(tests.sqlstate_as('service_role', $$select public.promote_admin('squatter@test.local'::text)$$), 'P0002',
          'and by address');
select is(tests.sqlstate_as('service_role', $$select public.promote_admin('nobody@test.local'::text)$$), 'P0002',
          'an unknown address raises instead of leaving a notice');
select is(tests.sqlstate_as('service_role', format('select public.promote_admin(%L::uuid)', gen_random_uuid())), 'P0002',
          'so does an unknown id');
select is(tests.sqlstate_as('service_role', format('select public.promote_admin(%L::uuid)', :'owner')), '00000',
          'a confirmed account is promoted by id');
select is((select role from public.profiles where id = :'owner'), 'admin', 'and is admin');
select is((select count(*)::int from public.profiles where id = :'squatter' and role = 'admin'), 0, 'the other one is not');
delete from public.profiles where id = :'owner';
select is(tests.sqlstate_as('service_role', $$select public.promote_admin(' Owner@Test.local '::text)$$), '00000',
          'by address: any case, and the profile row is made when it is missing');
select is((select email || ' ' || role from public.profiles where id = :'owner'), 'owner@test.local admin', 'with the right address');

-- A stale address: register one, then move away from it.
update auth.users set email = 'moved@test.local', email_confirmed_at = now() where id = :'squatter';
select is((select email from public.profiles where id = :'squatter'), 'moved@test.local', 'profiles.email follows auth.users.email');
select is(tests.sqlstate_as('service_role', $$select public.promote_admin('squatter@test.local'::text)$$), 'P0002',
          'the address an account left promotes nobody');

-- 4. grants and defaults --------------------------------------------------------------------------------
select is((select count(*)::int from pg_class c
            cross join unnest(array['anon', 'authenticated']) r
            where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v')
              and has_table_privilege(r, c.oid, 'TRUNCATE')), 0, 'anon and authenticated can truncate nothing');
select is((select count(*)::int
             from unnest(array['agents', 'app_settings', 'approvals', 'archive_purge_queue', 'atlas_decisions', 'board_projects',
                               'boards', 'profiles', 'project_edges', 'project_links', 'project_notes', 'project_repos',
                               'project_tags', 'projects', 'regions', 'share_links', 'tags', 'task_attachments',
                               'task_events', 'tasks']) t
            cross join unnest(array['authenticated', 'service_role']) r
            where has_table_privilege(r, 'public.' || t, 'SELECT') and has_table_privilege(r, 'public.' || t, 'INSERT')
              and has_table_privilege(r, 'public.' || t, 'UPDATE') and has_table_privilege(r, 'public.' || t, 'DELETE')),
          40, 'the signed-in admin and server code can read and write the 20 tables of 003-035');
select is(tests.probe_as('postgres', $$
  create function public.forgotten() returns int language sql as 'select 1';
  create table public.forgotten_table (id int);
  do $d$ declare r text; begin
    foreach r in array array['public', 'anon', 'authenticated'] loop
      if has_function_privilege(r, 'public.forgotten()', 'execute') then
        raise exception 'a new function is callable by %', r;
      end if;
      if has_table_privilege(r, 'public.forgotten_table', 'truncate') then
        raise exception 'a new table can be truncated by %', r;
      end if;
    end loop;
  end $d$ $$), '00000', 'a new function or table without its own revoke opens nothing');

-- 5. jobs and buckets -----------------------------------------------------------------------------------
select is((select array_agg(jobname order by jobname) from cron.job where jobname in ('torrelume-archive-daily', 'torrelume-mandates-expire')),
          array['torrelume-archive-daily', 'torrelume-mandates-expire'], 'both jobs are scheduled, once each');
select is((select array_agg(id || ' ' || public::text order by id) from storage.buckets
            where id in ('project-covers', 'task-media', 'mail-outbox')),
          array['mail-outbox false', 'project-covers false', 'task-media false'], 'the three buckets exist and are private');
select is((select count(*)::int from pg_policies where schemaname = 'storage' and tablename = 'objects'
              and policyname in ('torrelume_admin_project_covers', 'torrelume_admin_task_media')), 2, 'with the admin policies on two of them');

select * from finish();
rollback;
