-- The database side of the Sentinel page (migrations 070–071), after the real hardening script:
--   1. gateway_priced_models: shape, checks, who reads (the admin, server code) and who writes (nobody
--      through the API; the gateway's price sheet is loaded as postgres);
--   2. mint_mandate_key refuses an api mandate naming a model the gateway does not price, keeps
--      minting (and auditing) priced and subscription mandates, and fails closed on an empty table;
--   3. mandate_resume: the owner's alone (admin session; never the sentinel, the gateway or server code),
--      paused → active with both audit rows, refusals returned and audited;
--   4. sentinel_event_resolve: admin only, resolved_at once, audited, nothing else changes;
--   5. sentinela_overview: service_role only, today/month sums, the latest window sample, heartbeats;
--   6. §4b of the hardening script keeps exactly these grants; 7. the owner's phase change from the
--      project card.
begin;
set local search_path = tests, public, extensions;
select plan(94);

select tests.make_user('ui-admin@test.local', true) as admin_id \gset
select tests.make_user('ui-viewer@test.local', false) as viewer_id \gset
select tests.make_agent('test-ui') as agent_id \gset
select tests.make_agent('test-ui-off') as agent_off \gset
select tests.make_project('test-ui-a') as proj_a \gset

-- 1. gateway_priced_models ------------------------------------------------------------------------------
select has_table('public', 'gateway_priced_models', 'gateway_priced_models exists');
select ok((select relrowsecurity from pg_class where oid = 'public.gateway_priced_models'::regclass),
          'RLS is on');
insert into public.gateway_priced_models (model, provider, eur_in_per_mtok, eur_out_per_mtok)
values ('test/priced-a', 'testui', 1.5, 6), ('test/priced-b', 'testui', 0.25, 1);

select is(tests.value_as('authenticated',
            $$select count(*) from public.gateway_priced_models where model like 'test/%'$$,
            tests.claims(:'admin_id')), '2', 'the admin reads the price list');
select is(tests.value_as('authenticated',
            $$select count(*) from public.gateway_priced_models$$, tests.claims(:'viewer_id')), '0',
          'a signed-in non-admin sees no row');
select is(tests.sqlstate_as('anon', $$select 1 from public.gateway_priced_models$$), '42501',
          'anon cannot read it');
select is(tests.value_as('service_role',
            $$select count(*) from public.gateway_priced_models where model like 'test/%'$$), '2',
          'server code (service_role) reads it');
select is(tests.sqlstate_as('authenticated',
            $$insert into public.gateway_priced_models (model, provider, eur_in_per_mtok, eur_out_per_mtok)
              values ('test/free', 'testui', 0, 0)$$, tests.claims(:'admin_id')), '42501',
          'the admin session cannot add a priced model (only a direct connection, as postgres)');
select is(tests.sqlstate_as('authenticated',
            $$update public.gateway_priced_models set eur_in_per_mtok = 0 where model = 'test/priced-a'$$,
            tests.claims(:'admin_id')), '42501', 'nor change a price');
select is(tests.sqlstate_as('authenticated',
            $$delete from public.gateway_priced_models where model = 'test/priced-a'$$,
            tests.claims(:'admin_id')), '42501', 'nor delete one');
select is(tests.sqlstate_as('service_role',
            $$insert into public.gateway_priced_models (model, provider, eur_in_per_mtok, eur_out_per_mtok)
              values ('test/free', 'testui', 0, 0)$$), '42501', 'service_role cannot write it');
select is(tests.sqlstate_as('torrelume_sentinel', $$select 1 from public.gateway_priced_models$$), '42501',
          'the sentinel has no reach into it');
select is(tests.sqlstate_as('torrelume_gateway', $$select 1 from public.gateway_priced_models$$), '42501',
          'nor the gateway role');
select is(tests.sqlstate_as('postgres',
            $$insert into public.gateway_priced_models values ('test/nan', 'testui', 'NaN', 1)$$), '23514',
          'a NaN price is refused');
select is(tests.sqlstate_as('postgres',
            $$insert into public.gateway_priced_models values ('test/neg', 'testui', 1, -0.01)$$), '23514',
          'a negative price is refused');
select is(tests.sqlstate_as('postgres',
            $$insert into public.gateway_priced_models values ('rm -rf /', 'testui', 1, 1)$$), '23514',
          'a model id outside the mandates rule is refused');
select is(tests.sqlstate_as('postgres',
            $$insert into public.gateway_priced_models values ('test/x', 'Bad Provider', 1, 1)$$), '23514',
          'a malformed provider is refused');
select is(tests.sqlstate_as('postgres',
            $$insert into public.gateway_priced_models (model, provider, eur_in_per_mtok, eur_out_per_mtok)
              values ('test/ops', 'testui', 0.1, 0.2)
              on conflict (model) do update set eur_in_per_mtok = excluded.eur_in_per_mtok$$), '00000',
          'postgres upserts');

-- 2. mint_mandate_key and the price list -----------------------------------------------------------------
insert into public.mandates (agent_id, role, project_ids, capabilities, allowed_models, eur_per_day)
values (:'agent_id', 'builder', array[:'proj_a']::uuid[], '{project.read}', '{test/priced-a,test/priced-b}', 5)
returning id as m_priced \gset
insert into public.mandates (agent_id, role, project_ids, capabilities, allowed_models, eur_per_day)
values (:'agent_id', 'builder', array[:'proj_a']::uuid[], '{project.read}', '{test/priced-a,test/unpriced-x}', 5)
returning id as m_mixed \gset
insert into public.mandates (agent_id, role, meter, project_ids, capabilities, allowed_models)
values (:'agent_id', 'mac_sessions', 'subscription', array[:'proj_a']::uuid[], '{project.read}', '{claude-opus-5-6}')
returning id as m_sub \gset

select tests.value_as('authenticated', format('select public.mint_mandate_key(%L)::text', :'m_priced'),
                      tests.claims(:'admin_id')) as minted \gset
select matches(:'minted'::jsonb ->> 'key', '^gsk_[A-Za-z0-9_-]{32}$',
               'an api mandate whose models are all priced gets its key');
select is((select count(*)::int from public.audit_log
            where action = 'mandate.key_mint' and outcome = 'allowed' and actor_kind = 'owner'
              and resource = 'api_key:' || (:'minted'::jsonb ->> 'id')), 1,
          'and the mint is audited as before (mandate.key_mint, the owner)');
select matches(tests.error_as('authenticated', format('select public.mint_mandate_key(%L)', :'m_mixed'),
                              tests.claims(:'admin_id')),
               '^22023 mint_mandate_key: model\(s\) not priced by the gateway: test/unpriced-x ',
               'one unpriced model → refused (22023), naming the model');
select is((select count(*)::int from public.api_keys where mandate_id = :'m_mixed'), 0,
          'and no key row exists for it');
select matches(tests.value_as('authenticated', format('select public.mint_mandate_key(%L) ->> %L', :'m_sub', 'key'),
                              tests.claims(:'admin_id')), '^gsk_',
               'a subscription mandate is not priced (no € on that meter) and still gets its key');
select is(tests.sqlstate_as('authenticated', format('select public.mint_mandate_key(%L)', :'m_priced'),
                            tests.claims(:'viewer_id')), '42501', 'minting is still admin only');
delete from public.gateway_priced_models where model = 'test/priced-b';
select is(tests.sqlstate_as('authenticated', format('select public.mint_mandate_key(%L)', :'m_priced'),
                            tests.claims(:'admin_id')), '22023',
          'a model dropped from the sheet stops new keys for mandates naming it');
create temp table saved_prices on commit drop as select * from public.gateway_priced_models;
delete from public.gateway_priced_models;
select is(tests.sqlstate_as('authenticated',
            format('select public.mint_mandate_key(%L)', tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{project.read}')),
            tests.claims(:'admin_id')), '22023',
          'an empty price list refuses every api mandate (fail closed until prices are loaded)');
select matches(tests.value_as('authenticated', format('select public.mint_mandate_key(%L) ->> %L', :'m_sub', 'key'),
                              tests.claims(:'admin_id')), '^gsk_',
               'subscription mandates are unaffected by an empty price list');
insert into public.gateway_priced_models select * from saved_prices;
select ok((select p.prosecdef and p.proconfig = array['search_path=""'] from pg_proc p
            where p.oid = 'public.mint_mandate_key(uuid, text)'::regprocedure),
          'mint_mandate_key is still security definer with search_path = ''''');

-- 3. mandate_resume --------------------------------------------------------------------------------------
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{project.read}') as m_p \gset
select tests.mint(:'m_p', :'admin_id') as k_p \gset
update public.mandates set status = 'paused', paused_reason = 'test pause' where id = :'m_p';
select is(public.mandate_authorize(tests.sha256(:'k_p'), 'project.read', :'proj_a') ->> 'reason',
          'mandate_paused', 'fixture: the paused mandate''s key is refused');

select is(tests.sqlstate_as('anon', format('select public.mandate_resume(%L)', :'m_p')), '42501',
          'anon cannot resume');
select is(tests.sqlstate_as('service_role', format('select public.mandate_resume(%L)', :'m_p')), '42501',
          'server code (service_role) cannot resume');
select is(tests.sqlstate_as('torrelume_sentinel', format('select public.mandate_resume(%L)', :'m_p')), '42501',
          'the sentinel can never resume (it pauses and revokes, never grants)');
select is(tests.sqlstate_as('torrelume_gateway', format('select public.mandate_resume(%L)', :'m_p')), '42501',
          'nor the gateway role');
select is(tests.error_as('authenticated', format('select public.mandate_resume(%L)', :'m_p'),
                         tests.claims(:'viewer_id')),
          '42501 mandate_resume: an admin session is required', 'a signed-in non-admin is refused (42501)');
select is((select status::text from public.mandates where id = :'m_p'), 'paused', 'and nothing changed');

select tests.value_as('authenticated', format('select public.mandate_resume(%L, %L)::text', :'m_p', 'back on'),
                      tests.claims(:'admin_id')) as resumed \gset
select is(:'resumed'::jsonb ->> 'ok', 'true', 'the admin resumes a paused mandate');
select is(:'resumed'::jsonb ->> 'changed', 'true', 'changed: true');
select is(:'resumed'::jsonb ->> 'paused_reason_was', 'test pause', 'it says why it had been paused');
select is((select format('%s|%s', status, paused_reason is null) from public.mandates where id = :'m_p'),
          'active|t', 'active again, pause reason cleared (the 039 trigger)');
select is(public.mandate_authorize(tests.sha256(:'k_p'), 'project.read', :'proj_a') ->> 'ok', 'true',
          'its key works again at once');
select is((select count(*)::int from public.audit_log
            where resource = 'mandate:' || :'m_p' and action = 'mandate.active' and actor_kind = 'owner'), 1,
          'the trigger audits mandate.active as the owner');
select is((select format('%s|%s|%s', outcome, metadata ->> 'paused_reason_was', metadata ->> 'note')
             from public.audit_log where resource = 'mandate:' || :'m_p' and action = 'mandate.resume'),
          'allowed|test pause|back on', 'mandate.resume audit row: the old reason and the owner''s note');

select is(tests.value_as('authenticated', format('select public.mandate_resume(%L) ->> %L', :'m_p', 'changed'),
                         tests.claims(:'admin_id')), 'false', 'resuming an active mandate changes nothing');
select is((select count(*)::int from public.audit_log
            where resource = 'mandate:' || :'m_p' and action = 'mandate.resume'), 1,
          'and writes no second resume row');

select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{project.read}') as m_rev \gset
update public.mandates set status = 'revoked', paused_reason = 'test revoke' where id = :'m_rev';
select is(tests.value_as('authenticated', format('select public.mandate_resume(%L) ->> %L', :'m_rev', 'reason'),
                         tests.claims(:'admin_id')), 'mandate_revoked', 'a revoked mandate stays revoked');
select is((select format('%s|%s', outcome, reason) from public.audit_log
            where resource = 'mandate:' || :'m_rev' and action = 'mandate.resume'),
          'refused|mandate_revoked', 'the refusal is audited (returned, not raised)');
select is((select status::text from public.mandates where id = :'m_rev'), 'revoked', 'still revoked');

select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{project.read}') as m_exp \gset
update public.mandates set status = 'expired' where id = :'m_exp';
select is(tests.value_as('authenticated', format('select public.mandate_resume(%L) ->> %L', :'m_exp', 'reason'),
                         tests.claims(:'admin_id')), 'mandate_expired', 'an expired mandate is not resumed');

select tests.make_mandate(:'agent_off', array[:'proj_a']::uuid[], '{project.read}') as m_off \gset
update public.mandates set status = 'paused', paused_reason = 'test' where id = :'m_off';
update public.agents set active = false where id = :'agent_off';
select is(tests.value_as('authenticated', format('select public.mandate_resume(%L) ->> %L', :'m_off', 'reason'),
                         tests.claims(:'admin_id')), 'agent_inactive', 'nor one whose agent is inactive');
select is((select status::text from public.mandates where id = :'m_off'), 'paused', 'it stays paused');

select is(tests.value_as('authenticated', format('select public.mandate_resume(%L) ->> %L', gen_random_uuid(), 'reason'),
                         tests.claims(:'admin_id')), 'not_found', 'an unknown id answers not_found');
select is((select count(*)::int from public.audit_log
            where action = 'mandate.resume' and outcome = 'refused' and reason = 'not_found'), 1,
          'audited as a refusal');
select is(tests.value_as('authenticated', format('select public.mandate_resume(%L, %L) ->> %L', :'m_p', repeat('x', 501), 'reason'),
                         tests.claims(:'admin_id')), 'invalid_note', 'a note over 500 characters is refused');

-- After "Stop everything": one click per mandate brings it back, and it says it was the kill switch.
select tests.value_as('authenticated', $$select public.kill_switch('095 drill')::text$$,
                      tests.claims(:'admin_id')) as ks \gset
select is((select status::text from public.mandates where id = :'m_p'), 'paused', 'kill switch paused it');
select is(tests.value_as('authenticated', format('select public.mandate_resume(%L) ->> %L', :'m_p', 'paused_reason_was'),
                         tests.claims(:'admin_id')), 'kill_switch', 'resume after the kill switch says so');
select is((select count(*)::int from public.mandates where id = :'m_sub' and status = 'paused'), 1,
          'the other mandates stay paused until the owner resumes each');

-- 4. sentinel_event_resolve -------------------------------------------------------------------------------
insert into public.sentinel_events (rule, severity, subject_mandate_id, detail, action_taken)
values ('test.ui', 'alert', :'m_p', '{"summary": "095 event"}', 'paused_mandate')
returning id as ev \gset
create temp table ev_before on commit drop as
  select to_jsonb(e) - 'resolved_at' as j from public.sentinel_events e where id = :'ev';

select is(tests.sqlstate_as('anon', format('select public.sentinel_event_resolve(%s)', :'ev')), '42501',
          'anon cannot resolve');
select is(tests.sqlstate_as('service_role', format('select public.sentinel_event_resolve(%s)', :'ev')), '42501',
          'server code cannot resolve');
select is(tests.sqlstate_as('torrelume_sentinel', format('select public.sentinel_event_resolve(%s)', :'ev')), '42501',
          'the sentinel cannot resolve its own events');
select is(tests.error_as('authenticated', format('select public.sentinel_event_resolve(%s)', :'ev'),
                         tests.claims(:'viewer_id')),
          '42501 sentinel_event_resolve: an admin session is required', 'a non-admin is refused (42501)');

select tests.value_as('authenticated', format('select public.sentinel_event_resolve(%s, %L)::text', :'ev', 'visto'),
                      tests.claims(:'admin_id')) as resolved \gset
select is(:'resolved'::jsonb ->> 'changed', 'true', 'the admin marks it resolved');
select isnt((select resolved_at from public.sentinel_events where id = :'ev'), null, 'resolved_at is set');
select is((select to_jsonb(e) - 'resolved_at' from public.sentinel_events e where id = :'ev'),
          (select j from ev_before), 'nothing else on the event changed');
select is((select format('%s|%s|%s|%s', outcome, actor_kind, metadata ->> 'rule', metadata ->> 'note')
             from public.audit_log where action = 'sentinel_event.resolve' and resource = 'sentinel_event:' || :'ev'),
          'allowed|owner|test.ui|visto', 'audited: the owner, the rule and the note');
select resolved_at as first_resolved from public.sentinel_events where id = :'ev' \gset
select is(tests.value_as('authenticated', format('select public.sentinel_event_resolve(%s) ->> %L', :'ev', 'changed'),
                         tests.claims(:'admin_id')), 'false', 'resolving again changes nothing');
select is((select resolved_at from public.sentinel_events where id = :'ev'), :'first_resolved'::timestamptz,
          'the first resolved_at stays');
select is((select count(*)::int from public.audit_log
            where action = 'sentinel_event.resolve' and resource = 'sentinel_event:' || :'ev'), 1,
          'and no second audit row');
select is(tests.value_as('authenticated', 'select public.sentinel_event_resolve(-1) ->> ''reason''',
                         tests.claims(:'admin_id')), 'not_found', 'an unknown event answers not_found');
select is((select format('%s|%s', outcome, reason) from public.audit_log
            where action = 'sentinel_event.resolve' and resource = 'sentinel_event:-1'),
          'refused|not_found', 'audited as a refusal');

-- 5. sentinela_overview --------------------------------------------------------------------------------
select is(tests.sqlstate_as('authenticated', 'select public.sentinela_overview()', tests.claims(:'admin_id')),
          '42501', 'the admin session does not call the overview (the page loader uses server code)');
select is(tests.sqlstate_as('anon', 'select public.sentinela_overview()'), '42501', 'anon cannot');
select is(tests.sqlstate_as('torrelume_sentinel', 'select public.sentinela_overview()'), '42501', 'the sentinel cannot');

-- A fixed instant, so the day and month windows never depend on the clock.
select '2026-11-03 12:00:00+00' as t_now \gset
select tests.value_as('service_role', format('select public.sentinela_overview(%L)::text', :'t_now')) as before \gset
insert into public.usage_ledger (mandate_id, agent_id, project_id, meter, provider, model, cost_eur, occurred_at, source)
values (:'m_priced', :'agent_id', :'proj_a', 'api', 'testui', 'test/priced-a', 0.5,  '2026-11-03 09:00+00', 'gateway'),
       (:'m_priced', :'agent_id', :'proj_a', 'api', 'testui', 'test/priced-a', 0.25, '2026-11-01 09:00+00', 'gateway'),
       (:'m_priced', :'agent_id', :'proj_a', 'api', 'testui', 'test/priced-a', 4,    '2026-10-31 09:00+00', 'gateway'),
       (:'m_priced', :'agent_id', :'proj_a', 'api', 'testui', 'test/priced-a', 8,    '2026-11-03 13:00+00', 'gateway');
insert into public.usage_ledger (mandate_id, agent_id, meter, provider, five_hour_pct, seven_day_pct, resets_at,
                                 occurred_at, source)
values (:'m_sub', :'agent_id', 'subscription', 'anthropic', 12, 30, '2026-11-02 15:00+00', '2026-11-02 11:00+00', 'claude_statusline'),
       (:'m_sub', :'agent_id', 'subscription', 'anthropic', 42, 61, '2026-11-03 14:00+00', '2026-11-03 11:00+00', 'claude_statusline');
select tests.value_as('torrelume_sentinel',
  $$select public.sentinel_heartbeat('{"ok": true, "caps": {"mode": "soft", "month_total_eur": 100, "soft_until": "2026-11-17T00:00:00Z"}, "subscription_limits": {"five_hour_pct": 70, "seven_day_pct": 80}}')::text$$)
  as hb \gset
select tests.value_as('service_role', format('select public.sentinela_overview(%L)::text', :'t_now')) as ov \gset

select is(round((:'ov'::jsonb #>> '{spend,today_eur}')::numeric - (:'before'::jsonb #>> '{spend,today_eur}')::numeric, 4),
          0.5000, 'today = the UTC day so far (not yesterday, not after now)');
select is(round((:'ov'::jsonb #>> '{spend,month_eur}')::numeric - (:'before'::jsonb #>> '{spend,month_eur}')::numeric, 4),
          0.7500, 'month = since the 1st (October excluded)');
select is((select format('%s|%s', p ->> 'today_eur', p ->> 'month_eur')
             from jsonb_array_elements(:'ov'::jsonb #> '{spend,by_provider}') p where p ->> 'provider' = 'testui'),
          '0.50000000|0.75000000', 'per provider');
select is((select format('%s|%s', p ->> 'slug', p ->> 'month_eur')
             from jsonb_array_elements(:'ov'::jsonb #> '{spend,by_agent}') p where p ->> 'agent_id' = :'agent_id'),
          'test-ui|0.75000000', 'per agent, with its slug');
select is((select p ->> 'name'
             from jsonb_array_elements(:'ov'::jsonb #> '{spend,by_project}') p where p ->> 'project_id' = :'proj_a'),
          'Test test-ui-a', 'per project, with its name');
select is((select format('%s|%s', p ->> 'today_eur', p ->> 'month_eur')
             from jsonb_array_elements(:'ov'::jsonb #> '{spend,by_mandate}') p where p ->> 'mandate_id' = :'m_priced'),
          '0.50000000|0.75000000', 'per mandate (budget used on the mandates list)');
select is(format('%s|%s|%s', :'ov'::jsonb #>> '{subscription,five_hour_pct}', :'ov'::jsonb #>> '{subscription,seven_day_pct}',
                 :'ov'::jsonb #>> '{subscription,agent_slug}'),
          '42.00|61.00|test-ui', 'the latest window sample at or before now, with who reported it');
select ok((:'ov'::jsonb #>> '{subscription,resets_at}')::timestamptz = '2026-11-03 14:00+00',
          'with its reset time');
select ok(:'ov'::jsonb -> 'subscription' ? 'seven_day_resets_at',
          'the 7-day reset key is always there (filled once 060 has added the column)');
select is((select format('%s|%s', h ->> 'ok', h #>> '{caps,mode}')
             from jsonb_array_elements(:'ov'::jsonb -> 'heartbeats') h where h ->> 'service' = 'sentinel'),
          'true|soft', 'heartbeats carry ok and the sentinel''s caps, with their mode');

-- 6. §4b of the hardening script and the grants ------------------------------------------------------------
select is(torrelume_guard.check_hardening(), 'ok', 'harden self-check: ok with 070–071 applied');
select is((select count(*)::int from torrelume_guard.public_execute_violations()), 0,
          'no function in public is executable by PUBLIC, anon or authenticated outside the allowlist');
grant execute on function public.mandate_resume(uuid, text) to anon;
select is(torrelume_guard.repair_public_execute(), 1, 'mandate_resume for anon is a violation the repair revokes');
select ok(has_function_privilege('authenticated', 'public.mandate_resume(uuid, text)', 'EXECUTE'),
          'authenticated keeps mandate_resume (allowlisted)');
create temp table ui_fns (sig regprocedure primary key, want text[] not null) on commit drop;
insert into ui_fns values
  ('public.mint_mandate_key(uuid, text)', '{authenticated}'),
  ('public.mandate_resume(uuid, text)', '{authenticated}'),
  ('public.sentinel_event_resolve(bigint, text)', '{authenticated}'),
  ('public.sentinela_overview(timestamptz)', '{service_role}');
select is(coalesce((select array_agg(r order by r)
                      from unnest(array['anon', 'authenticated', 'torrelume_gateway', 'torrelume_sentinel',
                                        'public', 'service_role']) r
                     where has_function_privilege(r, f.sig, 'EXECUTE')), '{}'),
          f.want, f.sig::text || ': executable by exactly ' || f.want::text || ' after harden')
  from ui_fns f
 order by f.sig::text;
select is((select count(*)::int from ui_fns f join pg_proc p on p.oid = f.sig
            where p.prosecdef and p.proconfig = array['search_path=""']), 4,
          'all four are security definer with search_path = ''''');

-- 7. the owner moves a phase from the project card ----------------------------------------------------------
select is(tests.sqlstate_as('authenticated',
            format($$update public.projects set phase = 'build', phase_note = 'building the Sentinel page' where id = %L$$, :'proj_a'),
            tests.claims(:'admin_id')), '00000', 'the admin session changes the phase with a note');
select is((select format('%s|%s|%s', phase, phase_note, phase_updated_by) from public.projects where id = :'proj_a'),
          'build|building the Sentinel page|owner', 'stamped as the owner');
select is((select format('%s>%s|%s|%s', from_phase, to_phase, actor, note) from public.project_phase_history
            where project_id = :'proj_a'),
          'idea>build|owner|building the Sentinel page', 'one history row, actor owner, with the note');
select is(tests.value_as('authenticated',
            format($$with u as (update public.projects set phase = 'launch' where id = %L returning 1) select count(*) from u$$, :'proj_a'),
            tests.claims(:'viewer_id')), '0', 'a non-admin changes nothing (RLS)');

select * from finish();
rollback;
