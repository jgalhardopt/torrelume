-- MCP (043–046), the sentinel (050–052) and the Claude Code pack (060–061) together, after the real
-- hardening script. What none of their own files can show:
--   1. §4b of the script (the public-function allowlist) keeps kill_switch for authenticated ("Stop
--      everything" runs in the owner's session) and leaves every 050–052 function with exactly its
--      migration's grants;
--   2. the kill switch stops MCP access at once: an agent's out-of-mandate MCP calls are audited the
--      way the out-of-mandate rule counts them, and after kill_switch the same key is refused;
--   3. sentinel_briefing counts refused attempts, not rows: an `mcp.auth` / `hooks.auth` aggregate row
--      (a minute of key-less failures per IP, folded into one row) weighs metadata.count;
--   4. 060–061 keep exactly their grants after 050–052 and the script; a window sample goes through
--      agent_record_subscription_sample (051 left record_usage to the gateway's own source only),
--      carries both resets, and the sentinel and the briefing read it; only mac_sessions mandates send
--      window samples, and the window rule and the briefing read only theirs; the ci_claude template is
--      on the subscription meter and its key answers an MCP ping until the sentinel pauses it;
--   5. torrelume_sentinel executes check_hardening() (and nothing else in torrelume_guard) and sees allowlist
--      drift through it;
--   6. a gateway call to a stopped key counts as a refusal.
begin;
set local search_path = tests, public, extensions;
select plan(52);

\set tl_sig 'public.agent_task_list(text, uuid, text[], text[], boolean, text, uuid, uuid[], text, boolean, boolean, integer, integer, text)'
select tests.make_user('wa-admin@test.local', true) as admin_id \gset
select tests.make_agent('test-wa') as agent_id \gset
select tests.make_project('test-wa-a') as proj_a \gset
select tests.make_project('test-wa-b') as proj_b \gset
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[],
  '{project.read,task.read,task.write,note.write,report.write,approval.request}') as m1 \gset
select tests.sha256(tests.mint(:'m1', :'admin_id')) as k1 \gset

-- 1. §4b of the hardening script and the 050–052 / 060–061 grants ------------------------------------------
select is(torrelume_guard.check_hardening(), 'ok', 'harden self-check: ok with 037–061 applied');
select is((select count(*)::int from torrelume_guard.public_execute_violations()), 0,
          'no function in public is executable by PUBLIC, anon or authenticated outside the allowlist');
select ok(has_function_privilege('authenticated', 'public.kill_switch(text)', 'EXECUTE'),
          'authenticated keeps kill_switch after harden (allowlisted; 051 grants it)');
grant execute on function public.kill_switch(text) to anon;
select is((select array_agg(v.fn::oid || ' to ' || v.grantee) from torrelume_guard.public_execute_violations() v),
          array['public.kill_switch(text)'::regprocedure::oid || ' to anon'],
          'kill_switch for anon is a violation, and the only one');
select is(torrelume_guard.repair_public_execute(), 1, 'the repair revokes exactly that grant');
select ok(not has_function_privilege('anon', 'public.kill_switch(text)', 'EXECUTE'), 'anon no longer runs kill_switch');
select ok(has_function_privilege('authenticated', 'public.kill_switch(text)', 'EXECUTE'),
          'authenticated still does (the repair leaves the allowlist alone)');

-- Exactly the migration's callers, among every role that could reach a function in public.
create temp table wa_fns (sig regprocedure primary key, want text[] not null) on commit drop;
insert into wa_fns values
  ('public.service_heartbeat_write(text, jsonb)', '{}'),
  ('public.sentinel_heartbeat(jsonb)', '{torrelume_sentinel}'),
  ('public.ledger_heartbeat(jsonb)', '{torrelume_gateway}'),
  ('public.reconciler_heartbeat(jsonb)', '{service_role}'),
  ('public.sentinel_mark_notified(bigint)', '{torrelume_sentinel}'),
  ('public.gateway_key_context(text)', '{torrelume_gateway}'),
  ('public.kill_switch(text)', '{authenticated}'),
  ('public.sentinel_briefing(timestamptz, integer, text)', '{service_role}'),
  ('public.ledger_spend_since(uuid, timestamptz)', '{service_role}'),
  ('public.record_usage(public.usage_source, public.usage_meter, text, uuid, uuid, uuid, text, bigint, bigint, bigint, numeric, integer, public.usage_outcome, numeric, numeric, timestamptz, text, timestamptz)',
   '{torrelume_gateway}'),
  ('public.mandate_spend(uuid, text)', '{torrelume_gateway,torrelume_sentinel,service_role}'),
  ('public.agent_session_event(text, text, text, uuid, uuid, text, text, text, text, text, boolean, text, inet)',
   '{service_role}'),
  ('public.agent_record_subscription_sample(text, numeric, numeric, timestamptz, timestamptz, timestamptz, text, inet)',
   '{service_role}');
select is(coalesce((select array_agg(r order by r)
                      from unnest(array['anon', 'authenticated', 'torrelume_gateway', 'torrelume_sentinel',
                                        'public', 'service_role']) r
                     where has_function_privilege(r, f.sig, 'EXECUTE')), '{}'),
          array(select w from unnest(f.want) w order by w), f.sig::text || ': executable by exactly ' || f.want::text || ' after harden')
  from wa_fns f
 order by f.sig::text;

-- 2. MCP and the kill switch ---------------------------------------------------------------------------------
select is(tests.value_as('service_role', format(
  $$select public.agent_mcp_session(%L, 'mcp.initialize', true) ->> 'agent_slug'$$, :'k1')),
  'test-wa', 'MCP: the live mandate key opens a session');
select is((select count(*)::int from generate_series(1, 3) g
            where tests.value_as('service_role', format(
                    $$select public.agent_project_get(%L, %L) ->> 'reason'$$, :'k1', :'proj_b'))
                  = 'project_not_in_mandate'), 3,
          'MCP: three reads of a project outside the mandate are refused (project_not_in_mandate)');
select is((select count(*)::int from public.audit_log
            where outcome = 'refused' and actor_mandate_id = :'m1' and actor_kind = 'agent'
              and reason = 'project_not_in_mandate'), 3,
          'all three are audited with the mandate and a scope reason (what the out-of-mandate rule counts)');

select tests.value_as('authenticated', $$select public.kill_switch('drill')::text$$,
                      tests.claims(:'admin_id')) as ks \gset
select ok(:'ks'::jsonb -> 'mandate_ids' ? :'m1', 'kill_switch (the owner''s session, after harden) paused the mandate');
select is(tests.value_as('service_role', format(
  $$select public.agent_mcp_session(%L, 'mcp.tools_call', p_tool => 'task_create') ->> 'reason'$$, :'k1')),
  'mandate_paused', 'MCP: after the kill switch the same key gets no session (mandate_paused)');
select is(tests.value_as('service_role', format(
  $$select public.agent_task_create(%L, %L, 'after the kill switch') ->> 'reason'$$, :'k1', :'proj_a')),
  'mandate_paused', 'MCP: and a task_create with it is refused (mandate_paused)');
select is((select count(*)::int from public.tasks where title = 'after the kill switch'), 0,
          'no task was written');
select ok(exists (select 1 from public.audit_log
                   where outcome = 'refused' and actor_mandate_id = :'m1' and reason = 'mandate_paused'),
          'the refusals after the kill switch are audited with the mandate');

-- 3. sentinel_briefing counts attempts -------------------------------------------------------------------------
-- p_now one day ahead: "yesterday" is today, so the rows this transaction writes are in the window.
create temp table wa_brief (step text primary key, b jsonb not null) on commit drop;
create function pg_temp.brief() returns jsonb language sql as $f$
  select tests.value_as('service_role',
           $$select public.sentinel_briefing(now() + interval '1 day')::text$$)::jsonb -> 'refused';
$f$;
create function pg_temp.by_reason(p jsonb, p_reason text) returns bigint language sql as $f$
  select coalesce((select (e ->> 'count')::bigint from jsonb_array_elements(p -> 'audit_by_reason') e
                    where e ->> 'reason' = p_reason), 0);
$f$;
create function pg_temp.auth_row(p_count jsonb, p_mandate uuid default null, p_action text default 'mcp.auth')
returns text language sql as $f$
  select tests.error_as('service_role', format(
    $$select public.append_audit(p_actor_kind => 'agent', p_action => %L, p_outcome => 'refused',
                                 p_reason => 'auth_failed', p_actor_mandate_id => %L::uuid,
                                 p_metadata => jsonb_build_object('count', %L::jsonb, 'window_ms', 60000))$$,
    p_action, p_mandate, p_count));
$f$;

insert into wa_brief values ('0', pg_temp.brief());
select pg_temp.auth_row('250') as w1 \gset
insert into wa_brief values ('1', pg_temp.brief());
select is(((select b from wa_brief where step = '1') ->> 'audit_unknown_key')::bigint
          - ((select b from wa_brief where step = '0') ->> 'audit_unknown_key')::bigint, 250::bigint,
          'an mcp.auth aggregate row of 250 failures adds 250 key-less attempts, not 1');
select is(((select b from wa_brief where step = '1') ->> 'audit_total')::bigint
          - ((select b from wa_brief where step = '0') ->> 'audit_total')::bigint, 250::bigint,
          'and 250 to the refused total');
select is(pg_temp.by_reason((select b from wa_brief where step = '1'), 'auth_failed')
          - pg_temp.by_reason((select b from wa_brief where step = '0'), 'auth_failed'), 250::bigint,
          'and 250 to auth_failed in audit_by_reason (the briefing''s ordinary count)');

select pg_temp.auth_row('5000000') as w2 \gset
insert into wa_brief values ('2', pg_temp.brief());
select is(((select b from wa_brief where step = '2') ->> 'audit_total')::bigint
          - ((select b from wa_brief where step = '1') ->> 'audit_total')::bigint, 1000000::bigint,
          'one row weighs at most 1 000 000');

-- Weight 1 each: a non-numeric count, a row that carries a mandate (not an aggregate), another action.
select pg_temp.auth_row('"12"') as w3 \gset
select pg_temp.auth_row('40', :'m1') as w4 \gset
select pg_temp.auth_row('40', null, 'mcp.tools_call') as w5 \gset
insert into wa_brief values ('3', pg_temp.brief());
select is(((select b from wa_brief where step = '3') ->> 'audit_total')::bigint
          - ((select b from wa_brief where step = '2') ->> 'audit_total')::bigint, 3::bigint,
          'any other refused row weighs 1 (a non-numeric count, a row with a mandate, another action)');

select pg_temp.auth_row('30', null, 'hooks.auth') as w6 \gset
insert into wa_brief values ('4', pg_temp.brief());
select is(((select b from wa_brief where step = '4') ->> 'audit_unknown_key')::bigint
          - ((select b from wa_brief where step = '3') ->> 'audit_unknown_key')::bigint, 30::bigint,
          'a hooks.auth aggregate row (/api/hooks/claude-code) weighs its count too');

-- 4. the Claude Code pack (060–061) with the sentinel and the hardening script ------------------------------
select is((select array_agg(r || ':' || p order by r, p)
             from unnest(array['anon', 'authenticated', 'torrelume_gateway', 'torrelume_sentinel', 'service_role']) r,
                  unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
            where has_table_privilege(r, 'public.agent_sessions', p)),
          array['authenticated:SELECT', 'service_role:SELECT'],
          'agent_sessions after harden: authenticated (admin via RLS) and service_role read, nobody writes');

insert into public.mandates (agent_id, role, project_ids, capabilities, allowed_models, meter)
values (:'agent_id', 'mac_sessions', array[:'proj_a']::uuid[], '{project.read}', '{claude-opus-5-5}', 'subscription')
returning id as m_mac \gset
select tests.sha256(tests.mint(:'m_mac', :'admin_id')) as k_mac \gset
select is(tests.value_as('service_role', format(
  $$select public.agent_record_subscription_sample(%L, p_five_hour_pct => 74, p_seven_day_pct => 81.5,
      p_five_hour_resets_at => now() + interval '2 hours', p_seven_day_resets_at => now() + interval '3 days',
      p_observed_at => now()) ->> 'recorded'$$, :'k_mac')),
  'true', 'a window sample goes through agent_record_subscription_sample after 051 and harden');
select is((select row(meter, source, provider, resets_at = now() + interval '2 hours',
                      seven_day_resets_at = now() + interval '3 days')::text
             from public.usage_ledger where mandate_id = :'m_mac'),
          '(subscription,claude_statusline,anthropic,t,t)',
          'stored as a claude_statusline subscription row with both resets');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('claude_statusline', 'subscription', 'anthropic', p_mandate_id => %L,
                               p_five_hour_pct => 1)$$, :'m_mac')), '42501',
          'record_usage (051) still refuses claude_statusline: the pack''s RPC is the only writer');
select is(tests.value_as('torrelume_sentinel',
  $$select row(u.five_hour_pct::float8, u.seven_day_pct::float8, to_jsonb(u) ->> 'seven_day_resets_at' is not null)::text
      from public.usage_ledger u
      join public.mandates m on m.id = u.mandate_id and m.role = 'mac_sessions'
     where u.meter = 'subscription' and (u.five_hour_pct is not null or u.seven_day_pct is not null)
       and u.occurred_at <= now()
     order by u.occurred_at desc limit 1$$),
  '(74,81.5,t)', 'the sentinel''s own sample query (pg-store) reads it, 7-day reset included');
select is(tests.value_as('service_role',
  $$select (public.sentinel_briefing() -> 'subscription') ->> 'seven_day_resets_at' is not null$$),
  'true', 'sentinel_briefing''s latest sample carries seven_day_resets_at');

select is((select meter::text from public.mandate_templates where role = 'ci_claude'), 'subscription',
          'the ci_claude template is on the subscription meter (the window rule pauses it, the CI gate reads it)');
insert into public.mandates (agent_id, role, project_ids, capabilities, allowed_models, meter)
select :'agent_id', t.role, array[:'proj_a']::uuid[], t.capabilities, t.allowed_models, t.meter
  from public.mandate_templates t where t.role = 'ci_claude'
returning id as m_ci \gset
select tests.sha256(tests.mint(:'m_ci', :'admin_id')) as k_ci \gset
-- mac_sessions is the only sample source.
select is(tests.value_as('service_role', format(
  $$select public.agent_record_subscription_sample(%L, p_five_hour_pct => 99, p_observed_at => now()) ->> 'reason'$$,
  :'k_ci')), 'not_sample_source', 'a ci_claude key cannot send a window sample (not_sample_source)');
-- A sample row from another mandate (as if written some other way), newer than the real one: ignored.
insert into public.usage_ledger (occurred_at, mandate_id, agent_id, meter, provider, five_hour_pct, source, external_id)
values (now(), :'m_ci', :'agent_id', 'subscription', 'anthropic', 99, 'claude_statusline', 'wa-ci-sample');
select is(tests.value_as('torrelume_sentinel',
  $$select u.five_hour_pct::float8::text from public.usage_ledger u
      join public.mandates m on m.id = u.mandate_id and m.role = 'mac_sessions'
     where u.meter = 'subscription' and u.five_hour_pct is not null and u.occurred_at <= now()
     order by u.occurred_at desc, u.id desc limit 1$$),
  '74', 'the window rule''s sample query reads only mac_sessions samples (the ci_claude row is ignored)');
select is(tests.value_as('service_role',
  $$select (public.sentinel_briefing() -> 'subscription') ->> 'five_hour_pct'$$),
  '74.00', 'and so does the briefing');
select is(tests.value_as('service_role', format(
  $$select public.agent_mcp_session(%L, 'mcp.ping') ->> 'agent_slug'$$, :'k_ci')),
  'test-wa', 'the CI gate''s MCP ping with a ci_claude key passes while the mandate is active');
select tests.value_as('torrelume_sentinel', format(
  $$select public.sentinel_pause_mandate(%L, 'subscription_window: 5h 74 %% > 70 %%')::text$$, :'m_ci')) as _p \gset
select is(tests.value_as('service_role', format(
  $$select public.agent_mcp_session(%L, 'mcp.ping') ->> 'reason'$$, :'k_ci')),
  'mandate_paused', 'paused by the window rule, the ping says mandate_paused: the gate skips the job');

-- 5. the sentinel runs check_hardening() itself --------------------------------------------------------------
select is((select array_agg(p.oid::regprocedure::text order by 1) from pg_proc p
            where p.pronamespace = 'torrelume_guard'::regnamespace
              and has_function_privilege('torrelume_sentinel', p.oid, 'EXECUTE')),
          array['torrelume_guard.check_hardening()'], 'torrelume_sentinel executes check_hardening() and nothing else in torrelume_guard');
select is((select count(*)::int from unnest(array['public', 'anon', 'authenticated', 'service_role', 'torrelume_gateway']) r
            where has_function_privilege(r, 'torrelume_guard.check_hardening()', 'EXECUTE')), 0,
          'no API role and not the gateway role');
select is(tests.value_as('torrelume_sentinel', 'select torrelume_guard.check_hardening()'), 'ok',
          'as the sentinel it answers ok on the hardened database (security definer: it can read what it checks)');
grant execute on function :tl_sig to anon;
select matches(tests.error_as('torrelume_sentinel', 'select torrelume_guard.check_hardening()'),
               '^42501 hardening: .*agent_task_list.* to anon is executable outside the allowlist',
               'anon on a function outside the allowlist: the sentinel''s check fails (its rule turns that into critical)');
select is(torrelume_guard.repair_public_execute(), 1, 'and harden''s repair closes it again');

-- 6. a gateway call to a stopped key is refused_paused and the briefing counts it ---------------------------
insert into public.usage_ledger (occurred_at, mandate_id, agent_id, meter, provider, model, outcome, source, external_id)
values (now(), :'m1', :'agent_id', 'api', 'deepseek', 'deepseek-v4-flash', 'refused_paused', 'gateway', 'wa-paused-1'),
       (now(), :'m1', :'agent_id', 'api', 'deepseek', 'deepseek-v4-flash', 'refused_paused', 'gateway', 'wa-paused-2');
select is(tests.value_as('service_role',
  $$select e ->> 'count' from jsonb_array_elements(public.sentinel_briefing(now() + interval '1 day') -> 'refused' -> 'gateway_by_outcome') e
     where e ->> 'outcome' = 'refused_paused'$$),
  '2', 'sentinel_briefing lists gateway refused_paused rows (the briefing counts them as calls after a pause)');

select * from finish();
rollback;
