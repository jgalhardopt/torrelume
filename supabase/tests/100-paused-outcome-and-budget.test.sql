-- A stopped gateway key and a mandate's budget (migrations 085, 086), after the real hardening script:
--   a. usage_outcome gains `refused_paused` (a call to a known gateway key that is stopped: inactive
--      after a pause or "Stop everything", or expired), placed after refused_mandate; record_usage takes
--      it from the gateway role like any other outcome, keeps it in the row's identity (a re-pull with a
--      different outcome is refused), and nobody else may write it;
--   b. mandate_set_budget ("Edit budget") is the owner's alone (anon, service_role, the sentinel, the
--      gateway role and a signed-in non-admin are refused, nothing changes); the admin sets € per day,
--      € per month and tokens per minute of an api mandate, audited with the old and new figures;
--      the same figures again change nothing; every check of the mandates table (and the ones the
--      gateway copy needs) is a returned, audited refusal; a paused mandate stays paused;
--   c. §4b of the hardening script: authenticated executes mandate_set_budget (allowlisted), nobody else
--      does, and the repair revokes a stray grant.
begin;
set local search_path = tests, public, extensions;
select plan(61);
-- Only this file's rows: a database in use already holds audit rows of its own.
select coalesce(max(id), 0) as audit0 from public.audit_log \gset

select tests.make_user('pb-admin@test.local', true)   as admin_id  \gset
select tests.make_user('pb-viewer@test.local', false) as viewer_id \gset
select tests.make_agent('test-pb') as agent_id \gset
select tests.make_project('test-pb-p') as proj \gset
-- tests.make_mandate: api meter, {deepseek-flash}, 5 €/day, no month cap, no run cap, no tokens/min.
select tests.make_mandate(:'agent_id', array[:'proj']::uuid[], '{project.read}') as m_api \gset
select tests.make_mandate(:'agent_id', array[:'proj']::uuid[], '{project.read}') as m_paused \gset
update public.mandates set status = 'paused', paused_reason = 'sentinela: 100 % do orçamento diário'
 where id = :'m_paused';
select tests.make_mandate(:'agent_id', array[:'proj']::uuid[], '{project.read}') as m_run \gset
update public.mandates set eur_per_run = 1 where id = :'m_run';
select tests.make_mandate(:'agent_id', array[:'proj']::uuid[], '{project.read}') as m_rev \gset
update public.mandates set status = 'revoked', paused_reason = 'test revoke' where id = :'m_rev';
select tests.make_mandate(:'agent_id', array[:'proj']::uuid[], '{project.read}') as m_exp \gset
update public.mandates set status = 'expired' where id = :'m_exp';
insert into public.mandates (agent_id, role, meter, project_ids, capabilities, allowed_models)
values (:'agent_id', 'mac_sessions', 'subscription', array[:'proj']::uuid[], '{project.read}', '{claude-opus-5-6}')
returning id as m_sub \gset

/* ------------------------------------------------------------------------------------------------ */
/* a. refused_paused                                                                                */
/* ------------------------------------------------------------------------------------------------ */
select ok('refused_paused' = any (enum_range(null::public.usage_outcome)::text[]),
          'usage_outcome has refused_paused (085)');
select is(enum_range(null::public.usage_outcome)::text[],
          array['ok', 'refused_budget', 'refused_rate', 'refused_mandate', 'refused_paused', 'error'],
          'in order: after refused_mandate, before error');

select is(tests.value_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_model => 'deepseek-flash',
           p_outcome => 'refused_paused', p_external_id => 'pb-paused-1') ->> 'duplicate'$$,
  :'m_api')), 'false', 'the gateway records a call to a stopped key as refused_paused');
select is((select format('%s|%s|%s|%s', outcome, cost_eur::float8, agent_id, source) from public.usage_ledger
            where source = 'gateway' and external_id = 'pb-paused-1'),
          'refused_paused|0|' || :'agent_id' || '|gateway', 'the row: refused_paused, €0, the mandate''s agent');
select is(tests.value_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_model => 'deepseek-flash',
           p_outcome => 'refused_paused', p_external_id => 'pb-paused-1') ->> 'duplicate'$$,
  :'m_api')), 'true', 'a re-pull of the same row is a duplicate');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_model => 'deepseek-flash',
           p_outcome => 'refused_mandate', p_external_id => 'pb-paused-1')$$,
  :'m_api')), '23505', 'the same row with another outcome is refused (the outcome is part of the row)');
select is(tests.value_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_model => 'deepseek-v4-pro',
           p_outcome => 'refused_mandate', p_external_id => 'pb-scope-1') ->> 'duplicate'$$,
  :'m_api')), 'false', 'a model outside the mandate is still refused_mandate');
select is(tests.sqlstate_as('torrelume_sentinel', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L,
           p_outcome => 'refused_paused', p_external_id => 'pb-paused-2')$$,
  :'m_api')), '42501', 'the sentinel cannot write a refused_paused row');
select is(tests.sqlstate_as('service_role', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L,
           p_outcome => 'refused_paused', p_external_id => 'pb-paused-3')$$,
  :'m_api')), '42501', 'nor service_role');
select is((select count(*)::int from public.usage_ledger
            where source = 'gateway' and external_id in ('pb-paused-2', 'pb-paused-3')), 0,
          'and no such row exists');

/* ------------------------------------------------------------------------------------------------ */
/* b. mandate_set_budget                                                                            */
/* ------------------------------------------------------------------------------------------------ */
select ok((select p.prosecdef and p.proconfig = array['search_path=""'] from pg_proc p
            where p.oid = 'public.mandate_set_budget(uuid, numeric, numeric, integer, text)'::regprocedure),
          'mandate_set_budget is security definer with search_path = ''''');

-- 1. who may call it -------------------------------------------------------------------------------------
select is(tests.sqlstate_as('anon', format('select public.mandate_set_budget(%L, 9, 90, 1000)', :'m_api')),
          '42501', 'anon cannot set a budget');
select is(tests.sqlstate_as('service_role', format('select public.mandate_set_budget(%L, 9, 90, 1000)', :'m_api')),
          '42501', 'server code (service_role) cannot');
select is(tests.sqlstate_as('torrelume_sentinel', format('select public.mandate_set_budget(%L, 9, 90, 1000)', :'m_api')),
          '42501', 'the sentinel cannot (raising a budget is a grant)');
select is(tests.sqlstate_as('torrelume_gateway', format('select public.mandate_set_budget(%L, 9, 90, 1000)', :'m_api')),
          '42501', 'nor the gateway role');
select is(tests.error_as('authenticated', format('select public.mandate_set_budget(%L, 9, 90, 1000)', :'m_api'),
                         tests.claims(:'viewer_id')),
          '42501 mandate_set_budget: an admin session is required', 'a signed-in non-admin is refused (42501)');
select is((select format('%s|%s|%s', eur_per_day::float8, eur_per_month, tokens_per_minute)
             from public.mandates where id = :'m_api'), '5||', 'nothing changed');
select is((select count(*)::int from public.audit_log where id > :audit0 and action = 'mandate.budget_set'), 0,
          'and no audit row came from a refused caller');

-- 2. the admin sets the budget ------------------------------------------------------------------------------
select tests.value_as('authenticated',
  format('select public.mandate_set_budget(%L, 7.5, 60, 150000, %L)::text', :'m_api', 'dia com mais trabalho'),
  tests.claims(:'admin_id')) as set1 \gset
select is(format('%s|%s', :'set1'::jsonb ->> 'ok', :'set1'::jsonb ->> 'changed'), 'true|true',
          'the admin sets € per day, € per month and tokens per minute');
select is((select format('%s|%s|%s|%s', eur_per_day::float8, eur_per_month::float8, tokens_per_minute, status)
             from public.mandates where id = :'m_api'), '7.5|60|150000|active', 'the mandate carries them');
select is(format('%s|%s|%s', (:'set1'::jsonb #>> '{old,eur_per_day}')::float8, :'set1'::jsonb #>> '{old,eur_per_month}',
                 :'set1'::jsonb #>> '{old,tokens_per_minute}'),
          '5||', 'it returns the old figures');
select is(format('%s|%s|%s', (:'set1'::jsonb #>> '{new,eur_per_day}')::float8,
                 (:'set1'::jsonb #>> '{new,eur_per_month}')::float8, :'set1'::jsonb #>> '{new,tokens_per_minute}'),
          '7.5|60|150000', 'and the new ones');
select is(format('%s|%s|%s', :'set1'::jsonb ->> 'mandate_id', :'set1'::jsonb ->> 'meter', :'set1'::jsonb ->> 'status'),
          :'m_api' || '|api|active', 'with the mandate, its meter and status (the app syncs the gateway from it)');
select is((select format('%s|%s|%s|%s', outcome, actor_kind, metadata ->> 'note', metadata ->> 'agent_id')
             from public.audit_log where id > :audit0 and action = 'mandate.budget_set'
              and resource = 'mandate:' || :'m_api'),
          'allowed|owner|dia com mais trabalho|' || :'agent_id', 'one mandate.budget_set row: allowed, the owner, the note');
select is((select format('%s|%s|%s|%s', (metadata #>> '{from,eur_per_day}')::float8, metadata #>> '{from,eur_per_month}',
                         (metadata #>> '{to,eur_per_day}')::float8, (metadata #>> '{to,eur_per_month}')::float8)
             from public.audit_log where id > :audit0 and action = 'mandate.budget_set'
              and resource = 'mandate:' || :'m_api'),
          '5||7.5|60', 'it carries the old and the new figures');
select is((select count(*)::int from public.audit_log where id > :audit0 and action = 'mandate.update'
              and resource = 'mandate:' || :'m_api' and metadata ? 'eur_per_day' and metadata ? 'tokens_per_minute'), 1,
          'the mandates trigger records the column change too');

select tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 7.5, 60, 150000)::text', :'m_api'),
                      tests.claims(:'admin_id')) as set2 \gset
select is(format('%s|%s', :'set2'::jsonb ->> 'ok', :'set2'::jsonb ->> 'changed'), 'true|false',
          'the same figures again: ok, changed false');
select is((select count(*)::int from public.audit_log where id > :audit0
              and action in ('mandate.budget_set', 'mandate.update') and resource = 'mandate:' || :'m_api'), 2,
          'and no new audit row');

select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, null, 40, 1000) ->> %L', :'m_api', 'changed'),
                         tests.claims(:'admin_id')), 'true', 'a month cap alone is enough');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 0.0025, null, 1000) ->> %L', :'m_api', 'changed'),
                         tests.claims(:'admin_id')), 'true', 'a day cap alone too, to the fourth decimal');
select is((select format('%s|%s', eur_per_day::float8, eur_per_month) from public.mandates where id = :'m_api'),
          '0.0025|', 'the month cap is gone (null = no cap at that grain)');

select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 9, 90, 200000) ->> %L', :'m_paused', 'changed'),
                         tests.claims(:'admin_id')), 'true', 'a paused mandate''s budget can be raised');
select is((select format('%s|%s|%s', status, eur_per_day::float8, paused_reason) from public.mandates where id = :'m_paused'),
          'paused|9|sentinela: 100 % do orçamento diário', 'and it stays paused: editing never resumes');

-- 3. refusals: returned, audited, nothing written -------------------------------------------------------------
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 9, 90, 1000) ->> %L', gen_random_uuid(), 'reason'),
                         tests.claims(:'admin_id')), 'not_found', 'an unknown mandate: not_found');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 9, 90, 1000) ->> %L', :'m_sub', 'reason'),
                         tests.claims(:'admin_id')), 'not_api_meter', 'a subscription mandate has no € budget');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 9, 90, 1000) ->> %L', :'m_rev', 'reason'),
                         tests.claims(:'admin_id')), 'mandate_revoked', 'a revoked mandate: mandate_revoked');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 9, 90, 1000) ->> %L', :'m_exp', 'reason'),
                         tests.claims(:'admin_id')), 'mandate_expired', 'an expired mandate: mandate_expired');

select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, -1, 90, 1000) ->> %L', :'m_run', 'reason'),
                         tests.claims(:'admin_id')), 'invalid_budget', 'a negative € figure: invalid_budget');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, %L::numeric, 90, 1000) ->> %L', :'m_run', 'NaN', 'reason'),
                         tests.claims(:'admin_id')), 'invalid_budget', 'NaN: invalid_budget');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 9, %L::numeric, 1000) ->> %L', :'m_run', 'Infinity', 'reason'),
                         tests.claims(:'admin_id')), 'invalid_budget', 'Infinity: invalid_budget');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 1.00005, 90, 1000) ->> %L', :'m_run', 'reason'),
                         tests.claims(:'admin_id')), 'invalid_budget', 'more than 4 decimals: invalid_budget (never rounded silently)');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 9, 100000000, 1000) ->> %L', :'m_run', 'reason'),
                         tests.claims(:'admin_id')), 'invalid_budget', 'over 99 999 999 €: invalid_budget');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, null, null, 1000) ->> %L', :'m_run', 'reason'),
                         tests.claims(:'admin_id')), 'budget_missing', 'no day and no month cap: budget_missing');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 50, 10, 1000) ->> %L', :'m_run', 'reason'),
                         tests.claims(:'admin_id')), 'budget_order', 'a day cap above the month cap: budget_order');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 0.5, 10, 1000) ->> %L', :'m_run', 'reason'),
                         tests.claims(:'admin_id')), 'budget_order', 'a day cap below the mandate''s run cap: budget_order');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, null, 0.5, 1000) ->> %L', :'m_run', 'reason'),
                         tests.claims(:'admin_id')), 'budget_order', 'a month cap below the run cap: budget_order');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 9, 90, null) ->> %L', :'m_run', 'reason'),
                         tests.claims(:'admin_id')), 'invalid_tokens_per_minute', 'no tokens per minute: invalid_tokens_per_minute');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 9, 90, 0) ->> %L', :'m_run', 'reason'),
                         tests.claims(:'admin_id')), 'invalid_tokens_per_minute', 'zero tokens per minute too');
select is(tests.value_as('authenticated', format('select public.mandate_set_budget(%L, 9, 90, 1000, %L) ->> %L', :'m_run', repeat('x', 501), 'reason'),
                         tests.claims(:'admin_id')), 'invalid_note', 'a note over 500 characters: invalid_note');
select is((select format('%s|%s|%s|%s', eur_per_run::float8, eur_per_day::float8, eur_per_month, tokens_per_minute)
             from public.mandates where id = :'m_run'), '1|5||', 'nothing was written by any refusal');
select is((select count(*)::int from public.audit_log where id > :audit0 and action = 'mandate.budget_set'
              and outcome = 'refused' and resource = 'mandate:' || :'m_run'), 12,
          'each refusal on that mandate is one refused audit row');
select is((select string_agg(distinct reason, ',' order by reason) from public.audit_log
            where id > :audit0 and action = 'mandate.budget_set' and outcome = 'refused'),
          'budget_missing,budget_order,invalid_budget,invalid_note,invalid_tokens_per_minute,mandate_expired,mandate_revoked,not_api_meter,not_found',
          'with its reason');
select is((select metadata #>> '{to,eur_per_day}' from public.audit_log
            where id > :audit0 and action = 'mandate.budget_set' and outcome = 'refused'
              and resource = 'mandate:' || :'m_run' and metadata #>> '{to,eur_per_day}' = 'NaN'),
          'NaN', 'a NaN figure is named as text in the refusal (jsonb has no NaN)');
select is((select count(*)::int from public.mandates where id in (:'m_sub', :'m_rev', :'m_exp')
              and (eur_per_day is distinct from (case when id = :'m_sub' then null else 5 end) or tokens_per_minute is not null)), 0,
          'the refused mandates are untouched');

/* ------------------------------------------------------------------------------------------------ */
/* c. harden §4b                                                                                    */
/* ------------------------------------------------------------------------------------------------ */
select is(torrelume_guard.check_hardening(), 'ok', 'harden self-check: ok with 085 and 086 applied');
select is((select count(*)::int from torrelume_guard.public_execute_violations()), 0,
          'no function in public is executable by PUBLIC, anon or authenticated outside the allowlist');
select ok(torrelume_guard.public_execute_allowed('public.mandate_set_budget(uuid, numeric, numeric, integer, text)'::regprocedure, 'authenticated'),
          'mandate_set_budget is on the allowlist for authenticated');
select ok(not torrelume_guard.public_execute_allowed('public.mandate_set_budget(uuid, numeric, numeric, integer, text)'::regprocedure, 'anon'),
          'and for nobody else');
select is(coalesce((select array_agg(r order by r)
                      from unnest(array['anon', 'authenticated', 'torrelume_gateway', 'torrelume_sentinel',
                                        'public', 'service_role']) r
                     where has_function_privilege(r, 'public.mandate_set_budget(uuid, numeric, numeric, integer, text)', 'EXECUTE')), '{}'),
          array['authenticated'], 'after harden, exactly authenticated executes mandate_set_budget');
grant execute on function public.mandate_set_budget(uuid, numeric, numeric, integer, text) to anon;
select is(torrelume_guard.repair_public_execute(), 1, 'a grant to anon is a violation the repair revokes');
select ok(has_function_privilege('authenticated', 'public.mandate_set_budget(uuid, numeric, numeric, integer, text)', 'EXECUTE')
          and not has_function_privilege('anon', 'public.mandate_set_budget(uuid, numeric, numeric, integer, text)', 'EXECUTE'),
          'authenticated keeps it (allowlisted), anon does not');

select * from finish();
rollback;
