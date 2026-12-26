-- The sentinel (ADR-0021 D4/D5): the kill switch is admin-only and pauses everything;
-- sentinel_mark_notified sets notified_at and nothing else; the sentinel still cannot grant or
-- activate; each heartbeat row is writable only by its own role; the ledger puller's key lookup and
-- the briefing read are reachable only by their one caller.
begin;
set local search_path = tests, public, extensions;
select plan(75);

select tests.make_user('sen-admin@test.local', true)   as admin_id  \gset
select tests.make_user('sen-viewer@test.local', false) as viewer_id \gset
select tests.make_agent('test-sen-builder') as a_builder \gset
select tests.make_agent('test-sen-ci')      as a_ci      \gset
select tests.make_agent('test-sen-mac')     as a_mac     \gset
select tests.make_project('test-sen-p') as project_id \gset

select tests.make_mandate(:'a_builder', array[:'project_id']::uuid[], '{project.read,task.write}') as m_builder \gset
insert into public.mandates (agent_id, role, project_ids, capabilities, allowed_models, meter)
values (:'a_ci', 'ci_claude', array[:'project_id']::uuid[], '{project.read}', '{claude-sonnet-5-5}', 'subscription')
returning id as m_ci \gset
insert into public.mandates (agent_id, role, project_ids, capabilities, allowed_models, meter)
values (:'a_mac', 'mac_sessions', array[:'project_id']::uuid[], '{project.read}', '{claude-opus-5-5}', 'subscription')
returning id as m_mac \gset
insert into public.mandates (agent_id, role, project_ids, capabilities, allowed_models, eur_per_day, status, paused_reason)
values (:'a_builder', 'builder', array[:'project_id']::uuid[], '{project.read}', '{deepseek-flash}', 1, 'paused', 'paused by the owner')
returning id as m_paused \gset
select tests.make_mandate(:'a_builder', array[:'project_id']::uuid[], '{project.read}') as m_revoked \gset
update public.mandates set status = 'revoked', paused_reason = 'test' where id = :'m_revoked';
select tests.mint(:'m_builder', :'admin_id') as builder_key \gset

-- Only this file's mandates count below; anything left by other fixtures is set aside first.
create temp table mine (id uuid primary key) on commit drop;
insert into mine values (:'m_builder'), (:'m_ci'), (:'m_mac'), (:'m_paused'), (:'m_revoked');
update public.mandates set status = 'paused', paused_reason = 'set aside by 075'
 where status = 'active' and id not in (select id from mine);

-- 1. kill_switch: admin only -------------------------------------------------------------------
select is(tests.sqlstate_as('anon', $$select public.kill_switch('x')$$), '42501', 'kill_switch: anon refused');
select is(tests.sqlstate_as('service_role', $$select public.kill_switch('x')$$), '42501',
          'kill_switch: service_role refused (no EXECUTE)');
select is(tests.sqlstate_as('torrelume_sentinel', $$select public.kill_switch('x')$$), '42501',
          'kill_switch: the sentinel cannot call it');
select is(tests.sqlstate_as('torrelume_gateway', $$select public.kill_switch('x')$$), '42501',
          'kill_switch: the gateway cannot call it');
select is(tests.error_as('authenticated', $$select public.kill_switch('x')$$, tests.claims(:'viewer_id')),
          '42501 kill_switch: an admin session is required', 'kill_switch: a signed-in non-admin is refused');
select is((select count(*)::int from public.mandates where id in (select id from mine) and status = 'active'), 3,
          'a refused kill switch changed nothing (3 still active)');

select tests.value_as('authenticated', $$select public.kill_switch('drill')::text$$, tests.claims(:'admin_id'))
  as ks \gset
select is((:'ks'::jsonb ->> 'paused')::int, 3, 'admin: kill_switch paused the 3 active mandates');
select is((select count(*)::int from public.mandates where status = 'active'), 0, 'no mandate is active afterwards');
select is((select array_agg(id order by id) from public.mandates
            where id in (:'m_builder', :'m_ci', :'m_mac') and status = 'paused' and paused_reason = 'kill_switch'),
          (select array_agg(id order by id) from mine where id in (:'m_builder', :'m_ci', :'m_mac')),
          'the builder, ci_claude and mac_sessions mandates are paused with reason kill_switch');
select is((select paused_reason from public.mandates where id = :'m_paused'), 'paused by the owner',
          'an already paused mandate keeps its own reason');
select is((select status::text from public.mandates where id = :'m_revoked'), 'revoked', 'a revoked mandate stays revoked');
select is((select count(*)::int from public.sentinel_events
            where id = (:'ks'::jsonb ->> 'event_id')::bigint and rule = 'kill_switch' and severity = 'critical'
              and action_taken = 'kill_switch' and notified_at is null and resolved_at is null
              and (detail ->> 'paused')::int = 3 and detail ->> 'reason' = 'drill'), 1,
          'one critical kill_switch event (action kill_switch, not yet notified) carries the count and reason');
select is((select count(*)::int from public.audit_log
            where action = 'mandate.paused' and actor_kind = 'owner' and reason = 'kill_switch'
              and resource in ('mandate:' || :'m_builder', 'mandate:' || :'m_ci', 'mandate:' || :'m_mac')), 3,
          'each pause is audited as the owner');
select is((select count(*)::int from public.audit_log
            where action = 'kill_switch' and actor_kind = 'owner' and outcome = 'allowed' and reason = 'drill'), 1,
          'the kill switch itself is audited');
select is(public.mandate_authorize(tests.sha256(:'builder_key'), 'project.read', :'project_id') ->> 'reason',
          'mandate_paused', 'the builder''s torrelume key is refused at once (mandate_paused)');
select is(tests.value_as('authenticated', $$select (public.kill_switch(null) ->> 'paused')$$, tests.claims(:'admin_id')),
          '0', 'a second kill switch pauses nothing and still succeeds (no reason given)');

-- 2. sentinel_mark_notified: one column, once ------------------------------------------------------
select is(tests.sqlstate_as('torrelume_sentinel', format(
  $$insert into public.sentinel_events (rule, severity, subject_mandate_id, detail, action_taken)
    values ('mandate.out_of_scope', 'critical', %L, '{"summary":"3 refusals","dedupe":"075:oos"}', 'paused_mandate')$$,
  :'m_builder')), '00000', 'the sentinel inserts an event');
select id as ev from public.sentinel_events where detail ->> 'dedupe' = '075:oos' \gset
create temp table ev_before on commit drop as
  select to_jsonb(e) - 'notified_at' as row from public.sentinel_events e where id = :'ev';

select is(tests.value_as('torrelume_sentinel', format($$select public.sentinel_mark_notified(%s)::text$$, :'ev')),
          'true', 'sentinel_mark_notified: true the first time');
select isnt((select notified_at from public.sentinel_events where id = :'ev'), null, 'notified_at is set');
select is((select to_jsonb(e) - 'notified_at' from public.sentinel_events e where id = :'ev'),
          (select row from ev_before), 'no other column changed');
select notified_at as first_at from public.sentinel_events where id = :'ev' \gset
select is(tests.value_as('torrelume_sentinel', format($$select public.sentinel_mark_notified(%s)::text$$, :'ev')),
          'false', 'a second call answers false');
select is((select notified_at from public.sentinel_events where id = :'ev'), :'first_at'::timestamptz,
          '... and does not move the timestamp');
select is(tests.value_as('torrelume_sentinel', $$select public.sentinel_mark_notified(-1)::text$$), 'false',
          'an unknown event answers false');
select is(tests.sqlstate_as('anon', format($$select public.sentinel_mark_notified(%s)$$, :'ev')), '42501',
          'mark_notified: anon refused');
select is(tests.sqlstate_as('authenticated', format($$select public.sentinel_mark_notified(%s)$$, :'ev'),
          tests.claims(:'admin_id')), '42501', 'mark_notified: even the admin session cannot call it');
select is(tests.sqlstate_as('service_role', format($$select public.sentinel_mark_notified(%s)$$, :'ev')), '42501',
          'mark_notified: service_role refused');
select is(tests.sqlstate_as('torrelume_gateway', format($$select public.sentinel_mark_notified(%s)$$, :'ev')), '42501',
          'mark_notified: the gateway refused');
select is(tests.sqlstate_as('torrelume_sentinel', format(
  $$update public.sentinel_events set notified_at = null where id = %s$$, :'ev')), '42501',
          'the sentinel still cannot UPDATE an event directly');
select is(tests.sqlstate_as('torrelume_sentinel',
  $$insert into public.sentinel_events (rule, severity, detail, resolved_at)
    values ('x.y', 'digest', '{}', now())$$), '42501', 'the sentinel cannot insert an already-resolved event');
select is(tests.sqlstate_as('torrelume_sentinel',
  $$insert into public.sentinel_events (rule, severity, detail) values ('x.y', 'digest', '{"dedupe":"075:oos"}')$$),
          '23505', 'a second event with the same dedupe key is refused (unique)');
select is(tests.value_as('torrelume_sentinel',
  $$with i as (insert into public.sentinel_events (rule, severity, detail)
               values ('x.y', 'digest', '{"dedupe":"075:oos"}')
               on conflict ((detail ->> 'dedupe')) where detail ? 'dedupe' do nothing returning id)
    select count(*)::text from i$$), '0', '... and ON CONFLICT DO NOTHING turns it into a no-op');

-- 3. the sentinel still cannot grant or activate -------------------------------------------------------
select is(tests.sqlstate_as('torrelume_sentinel', format(
  $$update public.mandates set status = 'active' where id = %L$$, :'m_builder')), '42501',
          'sentinel: re-activating a kill-switched mandate refused');
select is(tests.sqlstate_as('torrelume_sentinel', format(
  $$insert into public.mandates (agent_id, project_ids, capabilities, allowed_models, eur_per_day)
    values (%L, %L, '{task.write}', '{deepseek-flash}', 1)$$, :'a_builder', array[:'project_id']::uuid[])), '42501',
          'sentinel: creating a mandate refused');
select is(tests.sqlstate_as('torrelume_sentinel', format($$select public.mint_mandate_key(%L)$$, :'m_builder')), '42501',
          'sentinel: minting a key refused');
select is(tests.value_as('torrelume_sentinel', format(
  $$select public.sentinel_pause_mandate(%L, 'again')::text$$, :'m_builder'))::jsonb ->> 'changed', 'false',
          'sentinel_pause_mandate on a paused mandate changes nothing');
select is((select status::text from public.mandates where id = :'m_builder'), 'paused', '... it stays paused');
select is(tests.sqlstate_as('torrelume_sentinel', $$select public.reconciler_heartbeat('{}')$$), '42501',
          'sentinel: cannot stamp the reconciler heartbeat');
select is(tests.sqlstate_as('torrelume_sentinel', $$select public.ledger_heartbeat('{}')$$), '42501',
          'sentinel: cannot stamp the ledger heartbeat');
select is(tests.sqlstate_as('torrelume_sentinel', $$select public.gateway_key_context('x')$$), '42501',
          'sentinel: no gateway key lookup');
select is(tests.sqlstate_as('torrelume_sentinel', $$select public.sentinel_briefing()$$), '42501',
          'sentinel: no briefing read (service_role only)');

-- 4. heartbeats: each row by its own role only ---------------------------------------------------------
-- From no rows: an installed database has them. Rolled back with the file.
delete from public.service_heartbeats;
select is(tests.value_as('torrelume_sentinel', $$select public.sentinel_heartbeat('{"n":1}')::text$$), '{}',
          'sentinel_heartbeat: first beat returns an empty previous detail');
select is(tests.value_as('torrelume_sentinel', $$select public.sentinel_heartbeat('{"n":2}')::text$$), '{"n": 1}',
          'sentinel_heartbeat: the next beat returns the previous detail');
select is((select row(beats, detail ->> 'n', beat_at = now(), prev_beat_at is not null)::text
             from public.service_heartbeats where service = 'sentinel'),
          '(2,2,t,t)', 'one sentinel row: 2 beats, latest detail, beat_at = database now()');
select is(tests.value_as('torrelume_gateway', $$select public.ledger_heartbeat('{"cursor":"2026-11-12T00:00:00Z"}')::text$$),
          '{}', 'ledger_heartbeat: the gateway role stamps the ledger_puller row');
select is(tests.value_as('torrelume_gateway', $$select public.ledger_heartbeat('{}') ->> 'cursor'$$),
          '2026-11-12T00:00:00Z', 'ledger_heartbeat hands back the previous cursor');
select is(tests.sqlstate_as('service_role', $$select public.reconciler_heartbeat('{"gateway":"ok"}')$$), '00000',
          'reconciler_heartbeat: service_role stamps the reconciler row');
select is((select array_agg(service order by service) from public.service_heartbeats),
          array['ledger_puller', 'reconciler', 'sentinel'], 'exactly one row per service');
select is(tests.sqlstate_as('torrelume_gateway', $$select public.sentinel_heartbeat('{}')$$), '42501',
          'the gateway cannot stamp the sentinel heartbeat');
select is(tests.sqlstate_as('service_role', $$select public.sentinel_heartbeat('{}')$$), '42501',
          'service_role cannot stamp the sentinel heartbeat');
select is(tests.sqlstate_as('service_role', $$select public.ledger_heartbeat('{}')$$), '42501',
          'service_role cannot stamp the ledger heartbeat');
select is(tests.sqlstate_as('authenticated', $$select public.sentinel_heartbeat('{}')$$, tests.claims(:'admin_id')),
          '42501', 'the admin session cannot stamp any heartbeat');
select is(tests.sqlstate_as('anon', $$select public.reconciler_heartbeat('{}')$$), '42501',
          'anon cannot stamp any heartbeat');
select is((select count(*)::int from unnest(array['anon', 'authenticated', 'service_role', 'torrelume_sentinel', 'torrelume_gateway']) r
            where has_function_privilege(r, 'public.service_heartbeat_write(text, jsonb)', 'EXECUTE')), 0,
          'nobody can call the shared writer (so nobody picks the service name)');
select is((select count(*)::int
             from unnest(array['anon', 'authenticated', 'service_role', 'torrelume_sentinel', 'torrelume_gateway']) r,
                  unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
            where has_table_privilege(r, 'public.service_heartbeats', p)
               or (p in ('INSERT', 'UPDATE') and has_any_column_privilege(r, 'public.service_heartbeats', p))), 0,
          'no role holds INSERT/UPDATE/DELETE/TRUNCATE on service_heartbeats');
select is(tests.sqlstate_as('torrelume_sentinel',
  $$update public.service_heartbeats set beat_at = now() + interval '1 day' where service = 'ledger_puller'$$),
          '42501', 'the sentinel cannot forge the puller''s heartbeat by UPDATE');
select is(tests.sqlstate_as('service_role',
  $$insert into public.service_heartbeats (service) values ('sentinel') on conflict do nothing$$), '42501',
          'service_role cannot insert a heartbeat row directly');
select is(tests.sqlstate_as('torrelume_sentinel', $$select public.sentinel_heartbeat('[1,2]')$$), '22023',
          'a heartbeat detail must be a JSON object');
select is(tests.sqlstate_as('torrelume_sentinel',
  format($$select public.sentinel_heartbeat(jsonb_build_object('x', %L))$$, repeat('a', 17000))), '23514',
          'a heartbeat detail over 16 KB is refused');
select is(tests.value_as('authenticated', $$select count(*)::text from public.service_heartbeats$$,
          tests.claims(:'admin_id')), '3', 'the admin reads the heartbeats');
select is(tests.value_as('authenticated', $$select count(*)::text from public.service_heartbeats$$,
          tests.claims(:'viewer_id')), '0', 'a non-admin sees none');

-- 5. gateway_key_context (the ledger puller) --------------------------------------------------------
update public.mandates set gateway_key_id = 'vk-060-builder' where id = :'m_builder';
select is(tests.value_as('torrelume_gateway', $$select public.gateway_key_context('vk-060-builder')::text$$)::jsonb,
          jsonb_build_object('mandate_id', :'m_builder'::uuid, 'meter', 'api'),
          'gateway_key_context: key id → mandate and meter');
select is(tests.value_as('torrelume_gateway', $$select coalesce(public.gateway_key_context('vk-unknown')::text, 'null')$$),
          'null', 'gateway_key_context: an unknown key id → null');
select is(tests.sqlstate_as('service_role', $$select public.gateway_key_context('vk-060-builder')$$), '42501',
          'gateway_key_context: service_role refused');

-- 6. sentinel_briefing (service_role) ------------------------------------------------------------------
select ok(tests.value_as('service_role', $$select public.sentinel_briefing()::text$$)::jsonb
            ?& array['spend', 'subscription', 'refused', 'expiring', 'events', 'heartbeats'],
          'sentinel_briefing: service_role gets every section');
select is((tests.value_as('service_role', $$select public.sentinel_briefing()::text$$)::jsonb
            -> 'events' ->> 'unnotified_critical')::int >= 1, true,
          'sentinel_briefing counts the kill switch as an unnotified critical event');
select is(tests.sqlstate_as('authenticated', $$select public.sentinel_briefing()$$, tests.claims(:'admin_id')),
          '42501', 'sentinel_briefing: not callable from a browser session');

-- 7. function hygiene ---------------------------------------------------------------------------------------
create temp table sentinel_fns (sig regprocedure primary key) on commit drop;
insert into sentinel_fns values
  ('public.service_heartbeat_write(text, jsonb)'), ('public.sentinel_heartbeat(jsonb)'),
  ('public.ledger_heartbeat(jsonb)'), ('public.reconciler_heartbeat(jsonb)'),
  ('public.sentinel_mark_notified(bigint)'), ('public.gateway_key_context(text)'),
  ('public.kill_switch(text)'), ('public.sentinel_briefing(timestamptz, integer, text)'),
  ('public.ledger_spend_since(uuid, timestamptz)');
select is((select count(*)::int from sentinel_fns f join pg_proc p on p.oid = f.sig
            where p.prosecdef and p.proconfig = array['search_path=""']), 9,
          'all 9 functions of the sentinel and the ledger puller are security definer with search_path = ''''');
select is((select count(*)::int from sentinel_fns f
            where has_function_privilege('public', f.sig, 'EXECUTE')
               or has_function_privilege('anon', f.sig, 'EXECUTE')), 0, 'neither PUBLIC nor anon executes any of them');
select is((select array_agg(p.proname::text order by p.proname) from sentinel_fns f join pg_proc p on p.oid = f.sig
            where has_function_privilege('authenticated', f.sig, 'EXECUTE')),
          array['kill_switch'], 'authenticated executes only kill_switch (which checks is_admin)');
select is((select array_agg(p.proname::text order by p.proname) from sentinel_fns f join pg_proc p on p.oid = f.sig
            where has_function_privilege('service_role', f.sig, 'EXECUTE')),
          array['ledger_spend_since', 'reconciler_heartbeat', 'sentinel_briefing'],
          'service_role executes ledger_spend_since, reconciler_heartbeat and sentinel_briefing');

-- 8. the sentinel no longer writes the ledger; the reconciler reads spend since an instant -----------------
select ok(not has_function_privilege('torrelume_sentinel',
  'public.record_usage(public.usage_source, public.usage_meter, text, uuid, uuid, uuid, text, bigint, bigint, bigint, numeric, integer, public.usage_outcome, numeric, numeric, timestamptz, text, timestamptz)',
  'EXECUTE'), 'torrelume_sentinel cannot execute record_usage (051 revoked it, and the hardening script agrees)');
select is((select count(*)::int from pg_proc where oid = 'public.record_usage(public.usage_source, public.usage_meter, text, uuid, uuid, uuid, text, bigint, bigint, bigint, numeric, integer, public.usage_outcome, numeric, numeric, timestamptz, text, timestamptz)'::regprocedure
             and prosrc like '%torrelume_sentinel%'), 0, 'record_usage has no session branch for the sentinel any more');
insert into public.usage_ledger (occurred_at, mandate_id, agent_id, meter, provider, cost_eur, source)
values (now() - interval '2 hours', :'m_builder', :'a_builder', 'api', 'deepseek', 0.25, 'gateway'),
       (now() - interval '2 days',  :'m_builder', :'a_builder', 'api', 'deepseek', 9.00, 'gateway');
select is(tests.value_as('service_role', format($$select public.ledger_spend_since(%L, now() - interval '1 day')::text$$, :'m_builder')),
          '0.25000000', 'ledger_spend_since: only rows since the instant');
select is(tests.sqlstate_as('torrelume_sentinel', format($$select public.ledger_spend_since(%L, now())$$, :'m_builder')), '42501',
          'ledger_spend_since: not the sentinel''s');
select is(tests.sqlstate_as('service_role', $$select public.ledger_spend_since(null, now())$$), '22023',
          'ledger_spend_since refuses a NULL mandate (it would read as 0: fail open)');

select * from finish();
rollback;
