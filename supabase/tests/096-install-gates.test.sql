-- The rules of migrations 072 and 082–084 and of the hardening script for database _supabase:
--   1. mint_mandate_key refuses an api mandate naming a Claude model (priced under provider
--      anthropic, or a claude-* id, priced or not), before the unpriced check; subscription
--      mandates keep minting Claude; non-Claude api mandates keep minting;
--   2. the checker template names priced non-Claude models; no api template names Claude;
--   3. database _supabase: PUBLIC and the two service roles cannot CONNECT, supabase_admin can, and
--      check_hardening() catches a grant back;
--   4. agent_session_event needs session.open (capability_missing at stage event, audited, checked
--      first); the mac_sessions template holds it; window samples need no capability;
--   5. the allowed audit row of a window sample at most once per mandate per rolling hour, every
--      refusal still audited.
begin;
set local search_path = tests, public, extensions;
select plan(54);

select tests.make_user('gates-admin@test.local', true) as admin_id \gset
select tests.make_agent('test-gates') as agent_id \gset
select tests.make_project('test-gates-a') as proj_a \gset

-- The refusal's SQLSTATE and hint, minted as the admin session.
create function pg_temp.mint_hint(p_mandate uuid, p_admin uuid) returns text language plpgsql as $$
declare
  v_state text;
  v_hint  text;
begin
  begin
    perform set_config('request.jwt.claims', tests.claims(p_admin)::text, true);
    set local session authorization authenticated;
    perform public.mint_mandate_key(p_mandate);
    reset session authorization;
    v_state := '00000';
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
  end;
  reset session authorization;
  perform set_config('request.jwt.claims', '', true);
  return v_state || coalesce(' ' || nullif(v_hint, ''), '');
end;
$$;

create function pg_temp.api_mandate(p_models text[]) returns uuid language sql as $$
  insert into public.mandates (agent_id, role, project_ids, capabilities, allowed_models, eur_per_day)
  values (current_setting('tests.agent')::uuid, 'builder', array[current_setting('tests.proj')::uuid],
          '{project.read}', p_models, 5)
  returning id;
$$;
select set_config('tests.agent', :'agent_id', true), set_config('tests.proj', :'proj_a', true);

-- 1. no Claude on the api meter ----------------------------------------------------------------------------
-- Priced here, in this transaction only: a Claude model the sheet still prices (provider anthropic),
-- a Claude id behind another provider, an anthropic model without a claude-* id, a capitalised id,
-- and a non-Claude id that merely contains the word.
insert into public.gateway_priced_models (model, provider, eur_in_per_mtok, eur_out_per_mtok)
values ('claude-haiku-5-5', 'anthropic', 0.089174, 0.445871),
       ('openrouter/anthropic/claude-opus-5-6', 'openrouter', 4.5, 22.5),
       ('test/anthropic-x', 'anthropic', 1, 5),
       ('test/CLAUDE-upper', 'testgates', 1, 5),
       ('test/myclaude-not', 'testgates', 1, 5)
on conflict (model) do nothing;

select pg_temp.api_mandate('{claude-haiku-5-5}') as m_haiku \gset
select pg_temp.api_mandate('{deepseek-flash,claude-haiku-5-5}') as m_mixed \gset
select pg_temp.api_mandate('{claude-sonnet-5-6}') as m_unpriced_claude \gset
select pg_temp.api_mandate('{openrouter/anthropic/claude-opus-5-6}') as m_routed \gset
select pg_temp.api_mandate('{test/anthropic-x}') as m_anthropic \gset
select pg_temp.api_mandate('{test/CLAUDE-upper}') as m_upper \gset
select pg_temp.api_mandate('{test/myclaude-not}') as m_word \gset
select pg_temp.api_mandate('{deepseek-flash,gemini/gemini-3.5-flash-lite}') as m_ok \gset

select is(pg_temp.mint_hint(:'m_haiku', :'admin_id'), '22023 claude_on_api_meter',
          'a priced Claude model (provider anthropic) on the api meter: refused (22023, hint claude_on_api_meter)');
select matches(tests.error_as('authenticated', format('select public.mint_mandate_key(%L)', :'m_mixed'),
                              tests.claims(:'admin_id')),
               '^22023 mint_mandate_key: Claude model\(s\) on the api meter: claude-haiku-5-5 ',
               'one Claude model among priced others: refused, naming only the Claude one');
select is((select count(*)::int from public.api_keys where mandate_id in (:'m_haiku', :'m_mixed')), 0,
          'and no key row exists for either');
select is(pg_temp.mint_hint(:'m_unpriced_claude', :'admin_id'), '22023 claude_on_api_meter',
          'an unpriced Claude id is refused as Claude (this check runs before the unpriced one)');
select is(pg_temp.mint_hint(:'m_routed', :'admin_id'), '22023 claude_on_api_meter',
          'a Claude id behind another provider (openrouter/anthropic/claude-…) is refused');
select is(pg_temp.mint_hint(:'m_anthropic', :'admin_id'), '22023 claude_on_api_meter',
          'any model the sheet prices under provider anthropic is refused, whatever its id');
select is(pg_temp.mint_hint(:'m_upper', :'admin_id'), '22023 claude_on_api_meter',
          'the id match is case-insensitive');
select is(pg_temp.mint_hint(:'m_word', :'admin_id'), '00000',
          'a non-Claude id that only contains the word (myclaude-…) is not refused');
select is(pg_temp.mint_hint(:'m_ok', :'admin_id'), '00000',
          'an api mandate on priced non-Claude models still gets its key');
select is((select count(*)::int from public.audit_log
            where action = 'mandate.key_mint' and outcome = 'allowed'
              and metadata ->> 'mandate_id' = :'m_ok'), 1,
          '… audited as before (mandate.key_mint)');
select is(pg_temp.mint_hint(pg_temp.api_mandate('{test/unpriced-gates}'), :'admin_id'), '22023 unpriced_models',
          'the unpriced check still answers for a non-Claude model (hint unpriced_models)');

insert into public.mandates (agent_id, role, meter, project_ids, capabilities, allowed_models)
values (:'agent_id', 'mac_sessions', 'subscription', array[:'proj_a']::uuid[], '{project.read}',
        '{claude-opus-5-6,claude-sonnet-5-6,claude-haiku-5-5}')
returning id as m_sub \gset
insert into public.mandates (agent_id, role, meter, project_ids, capabilities, allowed_models)
values (:'agent_id', 'ci_claude', 'subscription', array[:'proj_a']::uuid[], '{project.read}', '{claude-sonnet-5-6}')
returning id as m_ci \gset
select is(pg_temp.mint_hint(:'m_sub', :'admin_id'), '00000',
          'a mac_sessions mandate on the subscription meter still mints with Claude models');
select is(pg_temp.mint_hint(:'m_ci', :'admin_id'), '00000', 'so does a ci_claude one');
select is(tests.sqlstate_as('authenticated', format('select public.mint_mandate_key(%L)', :'m_ok'),
                            tests.claims(tests.make_user('gates-viewer@test.local', false))), '42501',
          'minting is still admin only');
select ok((select p.prosecdef and p.proconfig = array['search_path=""'] from pg_proc p
            where p.oid = 'public.mint_mandate_key(uuid, text)'::regprocedure),
          'mint_mandate_key is still security definer with search_path = ''''');
select is((select array_agg(r order by r) from unnest(array['public', 'anon', 'authenticated', 'service_role',
                                                              'torrelume_sentinel', 'torrelume_gateway']) r
            where has_function_privilege(r, 'public.mint_mandate_key(uuid, text)', 'EXECUTE')),
          array['authenticated'], 'and only authenticated executes it');

-- 2. the templates --------------------------------------------------------------------------------------------
select is((select allowed_models from public.mandate_templates where role = 'checker'),
          '{deepseek/deepseek-v4-flash,gemini/gemini-3.5-flash-lite}'::text[],
          'the checker template names deepseek-v4-flash and gemini-3.5-flash-lite (072)');
select is((select meter::text from public.mandate_templates where role = 'checker'), 'api',
          'the checker stays on the api meter');
select is((select count(*)::int from public.mandate_templates t, unnest(t.allowed_models) m
            where t.meter = 'api' and m ~* '(^|[/.])claude-'), 0,
          'no api template names a Claude model');
select is((select string_agg(role::text, ',' order by role) from public.mandate_templates t
            where exists (select 1 from unnest(t.allowed_models) m where m ~* '(^|[/.])claude-')),
          'mac_sessions,ci_claude', 'Claude stays in the two subscription templates');
select is((select string_agg(role::text || ' ' || array_to_string(allowed_models, ' '), ' | ' order by role)
             from public.mandate_templates where meter = 'subscription'),
          'mac_sessions claude-opus-5-6 claude-sonnet-5-6 claude-haiku-5-5 | ci_claude claude-opus-5-6 claude-sonnet-5-6',
          'the subscription templates name the current Claude models (152)');
-- What 082 means for the defaults: a mandate made from each api template mints once its models are
-- priced (here, in this transaction).
insert into public.gateway_priced_models (model, provider, eur_in_per_mtok, eur_out_per_mtok)
select distinct m, split_part(m, '/', 1), 1, 1
  from public.mandate_templates t, unnest(t.allowed_models) m
 where t.meter = 'api'
on conflict (model) do nothing;
select is((select count(*)::int from public.mandate_templates t
            where t.meter = 'api'
              and pg_temp.mint_hint(pg_temp.api_mandate(t.allowed_models), :'admin_id') <> '00000'), 0,
          'every api template''s default models mint (no Claude left in any of them)');

-- 3. database _supabase ---------------------------------------------------------------------------------------
-- Its owner depends on the image: supabase_admin when self-hosted, postgres under the Supabase CLI. An
-- owner keeps its own access; nobody else may have any.
select is((select array_agg(r order by r) from unnest(array['public', 'torrelume_sentinel', 'torrelume_gateway',
                                                              'postgres', 'authenticator', 'anon',
                                                              'authenticated', 'service_role']) r
            where has_database_privilege(r, '_supabase', 'CONNECT')
              and r <> (select pg_get_userbyid(datdba) from pg_database where datname = '_supabase')), null,
          '_supabase: neither PUBLIC nor any API or service role, nor postgres, can connect (its owner aside)');
select ok(has_database_privilege('supabase_admin', '_supabase', 'CONNECT'),
          'supabase_admin (the platform''s analytics and pooler login) still can');
select is((select array_agg(distinct a.grantee::regrole::text) from pg_database d, aclexplode(d.datacl) a
            where d.datname = '_supabase' and a.grantee not in (d.datdba, 'supabase_admin'::regrole)), null,
          'its ACL names nobody but its owner and supabase_admin');
select ok(has_database_privilege('postgres', 'postgres', 'CONNECT')
            and has_database_privilege('authenticator', 'postgres', 'CONNECT'),
          'database postgres is untouched (the app, PostgREST and the services connect there)');
select is(torrelume_guard.check_hardening(), 'ok', 'check_hardening() passes on the hardened database');
grant connect on database _supabase to torrelume_sentinel;
select throws_ok('select torrelume_guard.check_hardening()', '42501',
                 'hardening: torrelume_sentinel can connect to database _supabase',
                 'a CONNECT grant to the sentinel role is caught');
revoke connect on database _supabase from torrelume_sentinel;
grant connect on database _supabase to public;
select throws_ok('select torrelume_guard.check_hardening()', '42501',
                 'hardening: public can connect to database _supabase',
                 'and so is PUBLIC''s CONNECT coming back (the default after a re-created database)');
revoke connect on database _supabase from public;
select is(torrelume_guard.check_hardening(), 'ok', 'revoked again: ok');

-- 4. session.open ---------------------------------------------------------------------------------------------
select ok((select 'session.open' = any (capabilities) from public.mandate_templates where role = 'mac_sessions'),
          'the mac_sessions template holds session.open (084)');
select is((select capabilities::text from public.mandate_templates where role = 'mac_sessions'),
          '{project.read,task.read,task.write,note.write,report.write,phase.write,approval.request,session.open}',
          'and kept every other capability 039 gave it');

-- m_nos: a mac_sessions mandate without session.open (made before 084, or by hand) · m_tpl: made from the template.
insert into public.mandates (agent_id, role, meter, project_ids, capabilities, allowed_models)
values (:'agent_id', 'mac_sessions', 'subscription', array[:'proj_a']::uuid[], '{project.read,task.read}',
        '{claude-opus-5-6}')
returning id as m_nos \gset
insert into public.mandates (agent_id, role, meter, project_ids, capabilities, allowed_models)
select :'agent_id', t.role, t.meter, array[:'proj_a']::uuid[], t.capabilities, t.allowed_models
  from public.mandate_templates t where t.role = 'mac_sessions'
returning id as m_tpl \gset
select tests.sha256(tests.mint(:'m_nos', :'admin_id')) as k_nos \gset
select tests.sha256(tests.mint(:'m_tpl', :'admin_id')) as k_tpl \gset

select is(tests.value_as('service_role', format(
            $$select public.agent_session_event(%L, 'session_start', 'gates-1', p_project_id => %L)::text$$,
            :'k_nos', :'proj_a'))::jsonb - 'key_prefix' - 'mandate_id' - 'agent_id' - 'agent_slug',
          '{"ok": false, "stage": "event", "reason": "capability_missing"}'::jsonb,
          'without session.open: refused, capability_missing at stage event (the key itself is fine)');
select is((select count(*)::int from public.agent_sessions where mandate_id = :'m_nos'), 0,
          '… and no session row');
select is((select format('%s|%s|%s', outcome, reason, metadata ->> 'capability') from public.audit_log
            where action = 'hooks.session_start' and actor_mandate_id = :'m_nos'),
          'refused|capability_missing|session.open', '… audited as refused, naming the capability');
select is(tests.value_as('service_role', format(
            $$select public.agent_session_event(%L, 'prompt_submit', '../x') ->> 'reason'$$, :'k_nos')),
          'capability_missing', 'the capability is checked before the event''s own fields');
select is(tests.value_as('service_role', format(
            $$select public.agent_session_event(%L, 'session_start', 'gates-2', p_project_id => %L) ->> 'ok'$$,
            :'k_tpl', :'proj_a')),
          'true', 'a mandate made from the mac_sessions template records its session');
update public.mandates set capabilities = capabilities || '{session.open}' where id = :'m_nos';
select is(tests.value_as('service_role', format(
            $$select public.agent_session_event(%L, 'session_start', 'gates-1') ->> 'ok'$$, :'k_nos')),
          'true', 'once the owner adds session.open to the mandate, its sessions record');
update public.mandates set capabilities = '{project.read}' where id = :'m_nos';
select is(tests.value_as('service_role', format(
            $$select public.agent_record_subscription_sample(%L, 10, 20, null, null, now()) ->> 'recorded'$$,
            :'k_nos')),
          'true', 'a window sample needs no capability (mac_sessions on the subscription meter is the gate)');
select is((select count(*)::int
             from unnest(array['public.agent_session_event(text, text, text, uuid, uuid, text, text, text, text, text, boolean, text, inet)'::regprocedure,
                               'public.agent_record_subscription_sample(text, numeric, numeric, timestamptz, timestamptz, timestamptz, text, inet)'::regprocedure]) s(sig)
             join pg_proc p on p.oid = s.sig
            where p.prosecdef and p.proconfig = array['search_path=""']
              and has_function_privilege('service_role', s.sig, 'EXECUTE')
              and not has_function_privilege('authenticated', s.sig, 'EXECUTE')
              and not has_function_privilege('anon', s.sig, 'EXECUTE')
              and not has_function_privilege('torrelume_sentinel', s.sig, 'EXECUTE')
              and not has_function_privilege('torrelume_gateway', s.sig, 'EXECUTE')), 2,
          'both redefined pack RPCs: definer, search_path = '''', service_role only');

-- 5. window samples: the allowed audit row at most once per mandate per hour ------------------------------------
insert into public.mandates (agent_id, role, meter, project_ids, capabilities, allowed_models)
values (:'agent_id', 'mac_sessions', 'subscription', array[:'proj_a']::uuid[], '{project.read}', '{claude-opus-5-6}')
returning id as m_s \gset
select tests.sha256(tests.mint(:'m_s', :'admin_id')) as k_s \gset
create function pg_temp.sample(p_key text, p_pct numeric, p_at timestamptz) returns jsonb language sql as $$
  select tests.value_as('service_role', format(
    'select public.agent_record_subscription_sample(%L, %L::numeric, 20, null, null, %L)::text',
    p_key, p_pct, p_at))::jsonb;
$$;
create function pg_temp.allowed_rows(p_mandate uuid) returns int language sql as $$
  select count(*)::int from public.audit_log
   where action = 'hooks.subscription_sample' and outcome = 'allowed' and actor_mandate_id = p_mandate;
$$;

select is(pg_temp.sample(:'k_s', 30, now()) ->> 'recorded', 'true', 'first sample: recorded');
select is(pg_temp.allowed_rows(:'m_s'), 1, '… one allowed audit row');
select is((select metadata ->> 'audit' from public.audit_log
            where action = 'hooks.subscription_sample' and actor_mandate_id = :'m_s'),
          'first_in_hour', '… marked first_in_hour');
select is(pg_temp.sample(:'k_s', 31, now() - interval '1 minute') ->> 'recorded', 'true',
          'a sample of another minute: recorded in the ledger');
select is(pg_temp.sample(:'k_s', 32, now()) ->> 'duplicate', 'true', 'a repeat of the first minute: a duplicate');
select is(pg_temp.allowed_rows(:'m_s'), 1, 'still one allowed audit row within the hour');
select is((select count(*)::int from public.usage_ledger where mandate_id = :'m_s'), 2,
          'the ledger holds both samples (the record the audit row no longer repeats)');
select is(pg_temp.sample(:'k_s', 'NaN', now()) ->> 'reason', 'invalid_five_hour_pct', 'a NaN sample: refused');
select is(pg_temp.sample(:'k_s', 101, now()) ->> 'reason', 'invalid_five_hour_pct', 'above 100: refused');
select is((select count(*)::int from public.audit_log
            where action = 'hooks.subscription_sample' and outcome = 'refused' and actor_mandate_id = :'m_s'), 2,
          'every refusal is still its own refused audit row (no throttling of refusals)');

-- The window is a rolling hour from the last allowed row: one written 61 minutes ago no longer
-- counts, one 59 minutes ago still does. audit_log refuses back-dated rows (038), so the guard is
-- off for these two fixture rows only, inside this transaction (rolled back below).
insert into public.mandates (agent_id, role, meter, project_ids, capabilities, allowed_models)
values (:'agent_id', 'mac_sessions', 'subscription', array[:'proj_a']::uuid[], '{project.read}', '{claude-opus-5-6}')
returning id as m_old \gset
insert into public.mandates (agent_id, role, meter, project_ids, capabilities, allowed_models)
values (:'agent_id', 'mac_sessions', 'subscription', array[:'proj_a']::uuid[], '{project.read}', '{claude-opus-5-6}')
returning id as m_recent \gset
select tests.sha256(tests.mint(:'m_old', :'admin_id')) as k_old \gset
select tests.sha256(tests.mint(:'m_recent', :'admin_id')) as k_recent \gset
alter table public.audit_log disable trigger audit_log_guard_insert;
insert into public.audit_log (occurred_at, actor_kind, actor_mandate_id, action, outcome)
values (now() - interval '61 minutes', 'agent', :'m_old', 'hooks.subscription_sample', 'allowed'),
       (now() - interval '59 minutes', 'agent', :'m_recent', 'hooks.subscription_sample', 'allowed');
alter table public.audit_log enable always trigger audit_log_guard_insert;
select is(pg_temp.sample(:'k_old', 40, now()) ->> 'recorded', 'true', 'fixture: a sample for the mandate audited 61 min ago');
select is(pg_temp.allowed_rows(:'m_old'), 2, 'its last allowed row is over an hour old: a new one is written');
select is(pg_temp.sample(:'k_recent', 40, now()) ->> 'recorded', 'true', 'fixture: a sample for the one audited 59 min ago');
select is(pg_temp.allowed_rows(:'m_recent'), 1, '59 minutes is within the hour: no new row');

select * from finish();
rollback;
