-- Mandates: expiry defaults, budget and shape checks, keys minted from them (same format as
-- src/lib/crypto), existing global keys unaffected, templates, usage and spend.
begin;
set local search_path = tests, public, extensions;
select plan(102);

select tests.make_user('mandates-admin@test.local', true) as admin_id \gset
select tests.make_user('mandates-viewer@test.local', false) as viewer_id \gset
select tests.make_agent('test-mandates') as agent_id \gset
select tests.make_project('test-mandates-a') as proj_a \gset

-- Inserting as the admin session, the way the Sentinel page does. Returns the new id or the error.
-- An API mandate must list models and carry a day or month cap; unless a test names those columns
-- itself, the helper adds a valid pair so each test changes only the thing it is about.
create function pg_temp.ins(p_cols text, p_vals text) returns text language sql as $$
  select tests.value_as('authenticated',
    format('insert into public.mandates (agent_id, %s%s%s) values (%L, %s%s%s) returning id::text',
           p_cols,
           case when p_cols like '%allowed_models%' then '' else ', allowed_models' end,
           case when p_cols like '%eur_%' or p_vals like '%subscription%' then '' else ', eur_per_month' end,
           current_setting('tests.agent'), p_vals,
           case when p_cols like '%allowed_models%' then '' else $q$, '{deepseek-flash}'$q$ end,
           case when p_cols like '%eur_%' or p_vals like '%subscription%' then '' else ', 50' end),
    tests.claims(current_setting('tests.admin')::uuid));
$$;
select set_config('tests.agent', :'agent_id', true), set_config('tests.admin', :'admin_id', true);

-- 1. expiry defaults ---------------------------------------------------------------------------------------
select pg_temp.ins('role', $$'builder'$$) as m_builder \gset
select pg_temp.ins('role', $$'checker'$$) as m_checker \gset
select pg_temp.ins('role', $$'reviewer'$$) as m_reviewer \gset
select pg_temp.ins('capabilities', $$'{task.read}'$$) as m_custom \gset
select pg_temp.ins('role, expires_at', $$'checker', now() + interval '7 days'$$) as m_explicit \gset

select is((select expires_at from public.mandates where id = :'m_builder'::uuid), now() + interval '30 days',
          'builder: expires in 30 days by default');
select is((select expires_at from public.mandates where id = :'m_reviewer'::uuid), now() + interval '30 days',
          'reviewer: 30 days');
select is((select expires_at from public.mandates where id = :'m_checker'::uuid), now() + interval '90 days',
          'checker (loops): 90 days');
select is((select expires_at from public.mandates where id = :'m_custom'::uuid), now() + interval '30 days',
          'no role: 30 days');
select is((select expires_at from public.mandates where id = :'m_explicit'::uuid), now() + interval '7 days',
          'an explicit expiry is kept');
select is((select count(*)::int from public.mandates where expires_at = '-infinity'), 0,
          'the "not given" marker never reaches a stored row');
select matches(pg_temp.ins('expires_at', $$now() + interval '367 days'$$), '^ERROR 23514',
               'more than 366 days is refused');
select matches(pg_temp.ins('expires_at', $$now() - interval '1 minute'$$), '^ERROR 23514',
               'an expiry in the past is refused');
select matches(pg_temp.ins('created_at, expires_at', $$now() + interval '300 days', now() + interval '600 days'$$),
               '^ERROR 23514', 'a forward-dated created_at cannot stretch the 366-day cap');
select is((select created_by from public.mandates where id = :'m_builder'::uuid), :'admin_id'::uuid,
          'created_by is the admin who made it');
select is((select status::text from public.mandates where id = :'m_builder'::uuid), 'active', 'starts active');

-- 2. budgets ------------------------------------------------------------------------------------------------
select matches(pg_temp.ins('eur_per_run', '-1'), '^ERROR 23514', 'negative eur_per_run refused');
select matches(pg_temp.ins('eur_per_day', '-0.01'), '^ERROR 23514', 'negative eur_per_day refused');
select matches(pg_temp.ins('eur_per_month', '-5'), '^ERROR 23514', 'negative eur_per_month refused');
select matches(pg_temp.ins('tokens_per_minute', '-1'), '^ERROR 23514', 'negative tokens_per_minute refused');
select matches(pg_temp.ins('tokens_per_minute', '0'), '^ERROR 23514', 'zero tokens_per_minute refused');
select matches(pg_temp.ins('eur_per_run, eur_per_day', '6, 5'), '^ERROR 23514', 'per-run above per-day refused');
select matches(pg_temp.ins('eur_per_run, eur_per_month', $$'NaN', 50$$), '^ERROR 23514', 'eur_per_run = NaN refused');
select matches(pg_temp.ins('eur_per_day', $$'NaN'$$), '^ERROR 23514', 'eur_per_day = NaN refused');
select matches(pg_temp.ins('eur_per_month', $$'NaN'$$), '^ERROR 23514', 'eur_per_month = NaN refused');
select is(tests.sqlstate_as('authenticated', $$update public.mandate_templates set eur_per_month = 'NaN' where role = 'builder'$$,
                            tests.claims(:'admin_id')), '23514', 'a template budget cannot be NaN');
select matches(pg_temp.ins('eur_per_day, eur_per_month', '60, 50'), '^ERROR 23514',
               'per-day above per-month refused');
select matches(pg_temp.ins('meter, eur_per_month', $$'subscription', 10$$), '^ERROR 23514',
               'a subscription mandate carries no € budget');
select matches(pg_temp.ins('allowed_models, eur_per_run', $$'{deepseek-flash}', 0.5$$), '^ERROR 23514',
               'an API mandate needs a day or month cap');
select matches(pg_temp.ins('allowed_models, eur_per_month', $$'{}', 20$$), '^ERROR 23514',
               'an API mandate lists its models (the price sheet has no wildcard)');
select unalike(pg_temp.ins('allowed_models, eur_per_month', $$'{deepseek-flash}', 20$$), 'ERROR%',
              'with a month cap it is accepted');
select unalike(pg_temp.ins('meter, allowed_models', $$'subscription', '{claude-opus-5-5}'$$), 'ERROR%',
              'a subscription mandate needs no € cap');
select unalike(pg_temp.ins('eur_per_run, eur_per_day, eur_per_month', '0, 0, 0'), 'ERROR%',
              'zero budgets are allowed (a hard stop)');

-- 3. shape -------------------------------------------------------------------------------------------------
select matches(pg_temp.ins('capabilities', $$'{task.read,decide.approval}'$$), '^ERROR 22P02',
               'a capability outside the catalogue is refused');
select matches(pg_temp.ins('project_ids', format('%L', array[gen_random_uuid()])), '^ERROR 23503',
               'an unknown project is refused');
select matches(pg_temp.ins('allowed_models, eur_per_day', $$'{"rm -rf /"}', 1$$), '^ERROR 23514',
               'a model id that is not an identifier is refused');
select matches(pg_temp.ins('status', $$'revoked'$$), '^ERROR 23514', 'a mandate cannot be born revoked');
select matches(pg_temp.ins('status', $$'paused'$$), '^ERROR 23514', 'a paused mandate needs a reason');

select pg_temp.ins('project_ids, capabilities, allowed_models, eur_per_day',
  format('%L, %L, %L, 1', array[:'proj_a', :'proj_a']::uuid[], '{task.write,project.read,task.write}',
         '{deepseek-flash,gemini/gemini-3.5-flash-lite,deepseek-flash}')) as m_norm \gset
select is((select format('%s|%s|%s', project_ids, capabilities, allowed_models)
             from public.mandates where id = :'m_norm'::uuid),
          format('{%s}|{project.read,task.write}|{deepseek-flash,gemini/gemini-3.5-flash-lite}', :'proj_a'),
          'arrays are de-duplicated and sorted');

select is(tests.sqlstate_as('authenticated', format(
  $$update public.mandates set agent_id = %L where id = %L$$, tests.make_agent('test-mandates-other'),
  :'m_builder'), tests.claims(:'admin_id')), '23514', 'agent_id cannot change');
select is(tests.sqlstate_as('authenticated', format(
  $$update public.mandates set status = 'paused' where id = %L$$, :'m_builder'), tests.claims(:'admin_id')),
  '23514', 'pausing needs a reason');
select is(tests.sqlstate_as('authenticated', format(
  $$update public.mandates set status = 'paused', paused_reason = 'holiday' where id = %L$$, :'m_builder'),
  tests.claims(:'admin_id')), '00000', 'the admin pauses with a reason');
select is(tests.sqlstate_as('authenticated', format(
  $$update public.mandates set status = 'active' where id = %L$$, :'m_builder'), tests.claims(:'admin_id')),
  '00000', 'the admin re-activates');
select is((select paused_reason from public.mandates where id = :'m_builder'::uuid), null,
          're-activating clears the pause reason');
select is((select string_agg(action || ':' || actor_kind, ',' order by id) from public.audit_log
            where resource = 'mandate:' || :'m_builder'),
          'mandate.create:owner,mandate.paused:owner,mandate.active:owner', 'every change is audited, by the owner');
select is(tests.sqlstate_as('authenticated', format(
  $$update public.mandates set capabilities = '{task.read,task.write}' where id = %L$$, :'m_builder'),
  tests.claims(:'admin_id')), '00000', 'the admin widens a mandate');
select is((select metadata -> 'capabilities' ->> 'to' from public.audit_log
            where resource = 'mandate:' || :'m_builder' and action = 'mandate.update'),
          '["task.read", "task.write"]', 'the audit row carries the before/after of what changed');

-- 4. who may write ------------------------------------------------------------------------------------------
select is(tests.sqlstate_as('authenticated', format(
  $$insert into public.mandates (agent_id, allowed_models, eur_per_day) values (%L, '{deepseek-flash}', 1)$$,
  :'agent_id'), tests.claims(:'viewer_id')),
  '42501', 'a non-admin user cannot create a mandate');
select is(tests.sqlstate_as('service_role', format(
  $$insert into public.mandates (agent_id, allowed_models, eur_per_day) values (%L, '{deepseek-flash}', 1)$$,
  :'agent_id')), '42501',
  'service_role cannot create a mandate (agents write only through RPCs)');
select is(tests.sqlstate_as('authenticated', format(
  $$update public.mandates set gateway_key_id = 'vk-test-1' where id = %L$$, :'m_custom'),
  tests.claims(:'admin_id')), '00000', 'the gateway key id is recorded on the mandate');
select is(tests.sqlstate_as('authenticated', format(
  $$update public.mandates set gateway_key_id = 'vk-test-1' where id = %L$$, :'m_checker'),
  tests.claims(:'admin_id')), '23505', 'one gateway key belongs to one mandate');
select is(tests.sqlstate_as('authenticated', format(
  $$delete from public.mandates where id = %L$$, :'m_custom'), tests.claims(:'admin_id')), '42501',
  'nobody deletes a mandate (it ends revoked or expired)');

-- 5. keys -------------------------------------------------------------------------------------------------
select tests.value_as('authenticated', format('select public.mint_mandate_key(%L, %L)::text', :'m_builder', 'test key'),
                      tests.claims(:'admin_id')) as minted \gset
select matches(:'minted'::jsonb ->> 'key', '^gsk_[A-Za-z0-9_-]{32}$',
               'mint returns a gsk_ key of the same shape as src/lib/crypto/tokens.ts');
select is((select format('%s|%s|%s|%s|%s', k.key_hash = tests.sha256(:'minted'::jsonb ->> 'key'),
                         k.key_prefix = left(:'minted'::jsonb ->> 'key', 8), k.scopes, k.agent_id = :'agent_id'::uuid,
                         k.mandate_id = :'m_builder'::uuid)
             from public.api_keys k where k.id = (:'minted'::jsonb ->> 'id')::uuid),
          't|t|{}|t|t', 'stored as sha256 + 8-char prefix, no scopes, agent and mandate set');
select is((select count(*)::int from public.api_keys where key_hash = :'minted'::jsonb ->> 'key'), 0,
          'the plaintext is not stored');
select is((select metadata ->> 'key_prefix' from public.audit_log
            where action = 'mandate.key_mint' and resource = 'api_key:' || (:'minted'::jsonb ->> 'id')),
          left(:'minted'::jsonb ->> 'key', 8), 'the mint is audited (prefix only)');
select is(tests.sqlstate_as('authenticated', format('select public.mint_mandate_key(%L)', :'m_builder'),
                            tests.claims(:'viewer_id')), '42501', 'a non-admin user cannot mint');
select is(tests.sqlstate_as('service_role', format('select public.mint_mandate_key(%L)', :'m_builder')),
          '42501', 'service_role cannot mint');
select is(tests.sqlstate_as('anon', format('select public.mint_mandate_key(%L)', :'m_builder')),
          '42501', 'anon cannot mint');
update public.mandates set status = 'paused', paused_reason = 'test' where id = :'m_reviewer'::uuid;
select is(tests.sqlstate_as('authenticated', format('select public.mint_mandate_key(%L)', :'m_reviewer'),
                            tests.claims(:'admin_id')), '22023', 'no key from a paused mandate');

-- Mandate keys come only from mint_mandate_key (audited); the admin session cannot insert one.
select is(tests.sqlstate_as('authenticated', format(
  $$insert into public.api_keys (name, key_hash, key_prefix, scopes, mandate_id)
    values ('x', repeat('b', 64), 'gsk_bbbb', '{}', %L)$$, :'m_builder'), tests.claims(:'admin_id')),
  '42501', 'the admin session cannot insert a mandate key directly (only mint_mandate_key)');
-- Even through the minting path, a mandate key carries no global scope.
select is(tests.sqlstate_as('supabase_admin', format(
  $$select set_config('torrelume.minting', 'on', true);
    insert into public.api_keys (name, key_hash, key_prefix, scopes, mandate_id)
    values ('x', repeat('b', 64), 'gsk_bbbb', '{agent:act}', %L)$$, :'m_builder')),
  '23514', 'a mandate key can never carry a global scope');

-- Existing global keys: created and revoked by the admin session (src/actions/settings.ts), looked up
-- and stamped by server code (src/lib/{ingest,agent-api}/deps.ts + supabase-repository.ts).
select is(tests.sqlstate_as('authenticated',
  $$insert into public.api_keys (name, key_hash, key_prefix, scopes)
    values ('test-n8n', repeat('c', 64), 'gsk_cccc', '{ingest}')$$, tests.claims(:'admin_id')),
  '00000', 'a global key is still created as before (admin session)');
select is(tests.value_as('service_role',
  $$select row(id is not null, name, scopes, revoked_at, agent_id)::text from public.api_keys
     where key_hash = repeat('c', 64)$$), '(t,test-n8n,{ingest},,)', 'and found by the existing lookup');
select is(tests.sqlstate_as('service_role',
  $$update public.api_keys set last_used_at = now() where key_hash = repeat('c', 64)$$), '00000',
  'server code still stamps last_used_at');
select is(tests.sqlstate_as('authenticated',
  $$update public.api_keys set revoked_at = now() where key_hash = repeat('c', 64) and revoked_at is null$$,
  tests.claims(:'admin_id')), '00000', 'the admin session still revokes a key');

-- service_role can no longer make or reshape keys (039).
select is(tests.sqlstate_as('service_role', format(
  $$insert into public.api_keys (name, key_hash, key_prefix, scopes, mandate_id)
    values ('x', repeat('d', 64), 'gsk_dddd', '{}', %L)$$, :'m_custom')), '42501',
  'service_role cannot insert a key (no unaudited mandate keys)');
select is(tests.sqlstate_as('service_role', format(
  $$update public.api_keys set mandate_id = null, scopes = '{agent:act}' where id = %L$$,
  :'minted'::jsonb ->> 'id')), '42501', 'service_role cannot turn a mandate key into a global key');
select is(tests.sqlstate_as('service_role', $$delete from public.api_keys$$), '42501',
          'service_role cannot delete keys');
-- And nobody can move a key between mandates or swap its hash.
select is(tests.sqlstate_as('authenticated', format(
  $$update public.api_keys set mandate_id = null, scopes = '{agent:act}' where id = %L$$,
  :'minted'::jsonb ->> 'id'), tests.claims(:'admin_id')), '23514', 'api_keys.mandate_id is write-once');
select is(tests.sqlstate_as('authenticated', format(
  $$update public.api_keys set key_hash = repeat('e', 64) where id = %L$$, :'minted'::jsonb ->> 'id'),
  tests.claims(:'admin_id')), '23514', 'api_keys.key_hash is write-once');
select is((select is_nullable from information_schema.columns
            where table_schema = 'public' and table_name = 'api_keys' and column_name = 'mandate_id'),
          'YES', 'api_keys.mandate_id is nullable');

-- Revoking the mandate revokes its keys; the key is then refused.
select is(tests.sqlstate_as('authenticated', format(
  $$update public.mandates set status = 'revoked', paused_reason = 'done' where id = %L$$, :'m_builder'),
  tests.claims(:'admin_id')), '00000', 'the admin revokes the mandate');
select ok((select revoked_at is not null from public.api_keys where id = (:'minted'::jsonb ->> 'id')::uuid),
          'its key is revoked with it');

-- 6. templates ------------------------------------------------------------------------------------------------
select is((select array_agg(role::text order by role) from public.mandate_templates),
          array['builder', 'reviewer', 'checker', 'coordinator', 'mac_sessions', 'ci_claude'],
          'six role templates are seeded');
select hasnt_column('public', 'mandate_templates', 'project_ids', 'templates carry no projects (never "all")');
select is((select string_agg(role::text, ',' order by role) from public.mandate_templates where meter = 'subscription'
              and eur_per_run is null and eur_per_day is null and eur_per_month is null),
          'mac_sessions,ci_claude', 'mac_sessions and ci_claude are on the subscription meter, no € budget');
select is((select count(*)::int from public.mandate_templates
            where meter = 'api' and (eur_per_day is null or eur_per_month is null)), 0,
          'every API template has day and month budgets');
select is((select string_agg(role::text, ',' order by role) from public.mandate_templates
            where 'session.open' = any (capabilities)), 'mac_sessions',
          'only the mac_sessions template grants session.open (agent_session_event needs it, 084)');
select is((select string_agg(role::text, ',' order by role) from public.mandate_templates
            where 'phase.write' = any (capabilities)), 'coordinator,mac_sessions',
          'phase.write only for the coordinator and the owner''s own sessions');

-- 7. usage and spend -------------------------------------------------------------------------------------------
select tests.make_mandate(:'agent_id', array[:'proj_a']::uuid[], '{task.read}') as m_spend \gset
insert into public.mandates (agent_id, role, meter, allowed_models, capabilities)
values (:'agent_id', 'mac_sessions', 'subscription', '{claude-opus-5-5}', '{project.read}')
returning id as m_sub \gset
select tests.value_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_cost_eur => 1.25,
           p_input_tokens => 10, p_external_id => 'call-1')::text$$, :'m_spend')) as u1 \gset
select is(:'u1'::jsonb ->> 'duplicate', 'false', 'first call recorded');
select is(tests.value_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_cost_eur => 1.25,
           p_input_tokens => 10, p_external_id => 'call-1') ->> 'duplicate'$$, :'m_spend')), 'true',
  'the same row pulled again is a duplicate (idempotent re-pull)');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_cost_eur => 0.01,
           p_input_tokens => 10, p_external_id => 'call-1')$$, :'m_spend')), '23505',
  'the same external_id with a different cost is refused, not reported as a duplicate');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_cost_eur => 1.25,
           p_input_tokens => 10, p_external_id => 'call-1')$$, tests.make_mandate(:'agent_id', '{}', '{task.read}'))),
  '23505', 'the same external_id for another mandate is refused');
select is((select count(*)::int || ' ' || max(cost_eur)::text from public.usage_ledger where external_id = 'call-1'),
          '1 1.25000000', 'and the first row stands, unchanged');
select is(tests.value_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_cost_eur => 0.75)::text$$,
  :'m_spend')) not like 'ERROR%', true, 'second call recorded');
-- Earlier this month (unless today is the 1st) through record_usage; last month written directly, since
-- record_usage refuses anything older than 35 days. UTC days and months, like mandate_spend since 087
-- and the gateway's budgets.
select tests.value_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_cost_eur => 0.5,
           p_occurred_at => date_trunc('day', now(), 'UTC') - interval '1 hour')::text$$, :'m_spend')) as u3 \gset
insert into public.usage_ledger (occurred_at, mandate_id, agent_id, meter, provider, cost_eur, source)
values (now() - interval '40 days', :'m_spend', :'agent_id', 'api', 'deepseek', 9, 'gateway');
-- The sentinel does not write the ledger (051), and the status-line samples have an RPC of their own
-- (061). The sample is written directly here, as the subscription-meter fixture.
select is(tests.sqlstate_as('supabase_admin', format(
  $$insert into public.usage_ledger (mandate_id, meter, provider, five_hour_pct, seven_day_pct, resets_at, source)
    values (%L, 'subscription', 'anthropic', 42.5, 61, now() + interval '2 hours', 'claude_statusline')$$,
  :'m_sub')), '00000', 'a status-line window sample is recorded on the subscription mandate');
select is(tests.value_as('service_role', format($$select public.mandate_spend(%L, 'day')$$, :'m_spend'))::numeric,
          2.00::numeric, 'day spend: today''s api calls only');
select is(tests.value_as('service_role', format($$select public.mandate_spend(%L, 'month')$$, :'m_spend'))::numeric,
          2.00 + case when date_trunc('day', now(), 'UTC') - interval '1 hour'
                           >= date_trunc('month', now(), 'UTC') then 0.5 else 0 end,
          'month spend: this month''s api calls, not last month''s');
select is(tests.value_as('service_role', format($$select public.mandate_spend(%L, 'month')$$, :'m_sub'))::numeric,
          0::numeric, 'the subscription meter never counts as spend');
select tests.value_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'gemini', p_mandate_id => %L, p_cost_eur => 0.00000123,
           p_external_id => 'call-tiny') ->> 'id'$$, :'m_spend')) as tiny_id \gset
select is((select cost_eur from public.usage_ledger where id = :'tiny_id'::bigint), 0.00000123::numeric,
          'a call costing a fraction of a cent is stored to 8 decimals, not rounded to 0');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_outcome => 'refused_rate')$$,
  :'m_spend')), '00000', 'a 429 from the gateway is recorded as refused_rate');
select is(tests.sqlstate_as('service_role', format($$select public.mandate_spend(%L, 'week')$$, :'m_spend')),
          '22023', 'mandate_spend takes day or month');
select is(tests.sqlstate_as('service_role', format($$select public.mandate_spend(%L, null)$$, :'m_spend')),
          '22023', 'mandate_spend refuses a NULL period');
select is(tests.sqlstate_as('service_role', $$select public.mandate_spend(null, 'day')$$),
          '22023', 'mandate_spend refuses a NULL mandate (it would read as 0 spent: fail open)');
select is(tests.sqlstate_as('torrelume_gateway', $$select public.record_usage('gateway', 'api', 'deepseek', p_cost_eur => 1)$$),
          '22023', 'a gateway row needs its mandate');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'subscription', 'anthropic', p_mandate_id => %L, p_cost_eur => 0.1)$$,
  :'m_sub')), '23514', 'the subscription meter never carries €');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_agent_id => %L)$$,
  :'m_spend', tests.make_agent('test-mandates-stranger'))), '22023', 'an agent that does not hold the mandate is refused');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_cost_eur => 'NaN')$$, :'m_spend')),
  '22023', 'a NaN cost is refused');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'subscription', 'anthropic', p_mandate_id => %L,
           p_five_hour_pct => 'NaN')$$, :'m_sub')), '22023', 'a NaN window share is refused');
select is(tests.sqlstate_as('supabase_admin',
  $$insert into public.usage_ledger (meter, provider, cost_eur, source) values ('api', 'deepseek', 'NaN', 'gateway')$$),
  '23514', 'the ledger itself refuses a NaN cost, whoever writes it');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'subscription', 'anthropic', p_mandate_id => %L)$$, :'m_spend')),
  '22023', 'the meter must be the mandate''s');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_project_id => %L)$$,
  :'m_spend', tests.make_project('test-mandates-elsewhere'))), '22023', 'a project outside the mandate is refused');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_project_id => %L)$$,
  :'m_spend', :'proj_a')), '00000', 'a project inside the mandate is accepted');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_occurred_at => now() - interval '36 days')$$,
  :'m_spend')), '22023', 'older than 35 days is refused');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_occurred_at => now() + interval '6 minutes')$$,
  :'m_spend')), '22023', 'more than 5 minutes ahead is refused');
select is(tests.sqlstate_as('torrelume_gateway', format(
  $$select public.record_usage('gateway', 'api', 'deepseek', p_mandate_id => %L, p_occurred_at => now() - interval '34 days')$$,
  :'m_spend')), '00000', 'a 34-day-old provider row is accepted');

select * from finish();
rollback;
