-- The kill switch and the global keys (080), and a new key for a mandate (081), after the real
-- hardening script:
--   1. kill_switch suspends every live global key (mandate_id null, not revoked, not yet suspended)
--      and only those: revoked keys, an already suspended key and mandate keys are untouched; the
--      result, the critical event and the one audit row carry the count and the ids;
--   2. a suspended key is refused exactly like a revoked one by the database's key checks:
--      mandate_authorize, agent_key_check / agent_grant_check, the MCP session check and the Claude
--      Code hooks RPC (reason key_suspended; a revoked key stays key_revoked);
--   3. global_keys_resume is the owner's alone (anon, service_role, the sentinel, the gateway role and a
--      signed-in non-admin refused, nothing changed), clears suspended_at on the live global keys
--      only, audited, returns the count; a note over 500 characters is refused and audited;
--   4. mandate_rotate_key ("New key") revokes the mandate's live keys and mints one, atomically: a
--      refused mint (paused mandate, unknown mandate) leaves the old keys working; only the owner;
--   5. every global key created writes an api_key.global_create audit row (owner / system);
--      a mandate key does not;
--   6. §4b of the hardening script: authenticated still executes kill_switch, global_keys_resume and
--      mandate_rotate_key, nobody else does, and the repair revokes a stray grant.
begin;
set local search_path = tests, public, extensions;
select plan(93);

select tests.make_user('gkey-admin@test.local', true)   as admin_id  \gset
select tests.make_user('gkey-viewer@test.local', false) as viewer_id \gset
select tests.make_agent('test-gkey') as agent_id \gset
select tests.make_project('test-gkey-p') as proj \gset
select tests.make_mandate(:'agent_id', array[:'proj']::uuid[], '{project.read,task.read}') as m1 \gset
select tests.make_mandate(:'agent_id', array[:'proj']::uuid[], '{project.read}') as m_rot \gset
select tests.make_mandate(:'agent_id', array[:'proj']::uuid[], '{project.read}') as m_other \gset
select tests.make_mandate(:'agent_id', array[:'proj']::uuid[], '{project.read}') as m_paused \gset
select tests.mint(:'m1', :'admin_id') as k_m1 \gset
select tests.sha256(:'k_m1') as h_m1 \gset
select tests.sha256(tests.mint(:'m_paused', :'admin_id')) as h_paused \gset
update public.mandates set status = 'paused', paused_reason = 'test pause' where id = :'m_paused';

-- Global keys as the settings page makes them (here as the superuser; the audit trigger is tested in 5).
select tests.sha256('gsk_test_gkey_hermes') as h_g1 \gset
select tests.sha256('gsk_test_gkey_atlas')  as h_g2 \gset
select tests.sha256('gsk_test_gkey_old')    as h_g3 \gset
select tests.sha256('gsk_test_gkey_susp')   as h_g4 \gset
insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id) values
  ('hermes:test', :'h_g1', 'gsk_tgk1', '{ingest,agent:read,agent:act}', :'agent_id'),
  ('atlas:test',  :'h_g2', 'gsk_tgk2', '{agent:read,agent:act}', null);
insert into public.api_keys (name, key_hash, key_prefix, scopes, revoked_at)
values ('old:test', :'h_g3', 'gsk_tgk3', '{ingest}', now() - interval '1 day');
insert into public.api_keys (name, key_hash, key_prefix, scopes, suspended_at)
values ('susp:test', :'h_g4', 'gsk_tgk4', '{ingest}', now() - interval '1 hour');
select id as g1 from public.api_keys where key_hash = :'h_g1' \gset
select id as g2 from public.api_keys where key_hash = :'h_g2' \gset
select id as g3 from public.api_keys where key_hash = :'h_g3' \gset
select id as g4 from public.api_keys where key_hash = :'h_g4' \gset
select suspended_at as g4_at from public.api_keys where id = :'g4' \gset
select id as km1 from public.api_keys where key_hash = :'h_m1' \gset

-- What the switch should suspend: every live global key in this database, ours included.
select count(*)::int as n_live from public.api_keys
 where mandate_id is null and revoked_at is null and suspended_at is null \gset
-- Keys already suspended before this file (a database in use may have some).
select count(*)::int as n_susp0 from public.api_keys where suspended_at is not null and id <> :'g4' \gset
select coalesce(array_agg(id order by id), '{}')::text as live_ids from public.api_keys
 where mandate_id is null and revoked_at is null and suspended_at is null \gset

-- 0. shape -----------------------------------------------------------------------------------------------
select col_type_is('public', 'api_keys', 'suspended_at', 'timestamp with time zone', 'api_keys.suspended_at is a timestamptz');
select col_is_null('public', 'api_keys', 'suspended_at', 'and nullable (null = not suspended)');
select is((select count(*)::int from pg_proc p
            where p.oid in ('public.global_keys_resume(text)'::regprocedure,
                            'public.mandate_rotate_key(uuid, text)'::regprocedure,
                            'public.kill_switch(text)'::regprocedure,
                            'public.api_keys_audit_global_create()'::regprocedure)
              and p.prosecdef and p.proconfig = array['search_path=""']), 4,
          'the four functions of 080/081 are security definer with search_path = ''''');
select is(public.mandate_authorize(:'h_g1', 'project.read', :'proj') ->> 'reason', 'no_mandate',
          'before: a live global key is no_mandate at the database (it authorises by scope in the app)');

-- 1. kill_switch and the global keys -------------------------------------------------------------------------
select is(tests.error_as('authenticated', $$select public.kill_switch('x')$$, tests.claims(:'viewer_id')),
          '42501 kill_switch: an admin session is required', 'kill_switch: a signed-in non-admin is refused');
select is((select count(*)::int from public.api_keys where suspended_at is not null and id <> :'g4'), :'n_susp0'::int,
          'and no key was suspended by the refused call');

select tests.value_as('authenticated', $$select public.kill_switch('099 drill')::text$$, tests.claims(:'admin_id'))
  as ks \gset
select is((:'ks'::jsonb ->> 'suspended_keys')::int, :'n_live'::int,
          'kill_switch suspends every live global key (the count it returns)');
select ok((:'ks'::jsonb ->> 'suspended_keys')::int >= 2, 'at least this file''s two live global keys');
select is((select coalesce(array_agg(x::uuid order by x::uuid), '{}')::text
             from jsonb_array_elements_text(:'ks'::jsonb -> 'key_ids') x), :'live_ids',
          'key_ids are exactly the live global keys');
select ok(:'ks'::jsonb ?& array['paused', 'mandate_ids', 'event_id', 'suspended_keys', 'key_ids'],
          'the result keeps paused/mandate_ids/event_id and adds suspended_keys/key_ids');
select ok(:'ks'::jsonb -> 'mandate_ids' ? :'m1', 'and still pauses the mandates');
select is((select count(*)::int from public.api_keys
            where mandate_id is null and revoked_at is null and suspended_at is null), 0,
          'no live global key is left unsuspended');
select ok((select suspended_at is not null from public.api_keys where id = :'g1'), 'the Hermes-like key is suspended');
select ok((select suspended_at is not null from public.api_keys where id = :'g2'), 'the Atlas-like key is suspended');
select ok((select suspended_at is null and revoked_at is not null from public.api_keys where id = :'g3'),
          'a revoked global key is left as it was (revoked, not suspended)');
select is((select suspended_at from public.api_keys where id = :'g4'), :'g4_at'::timestamptz,
          'an already suspended key keeps its own suspended_at');
select ok(not (:'ks'::jsonb -> 'key_ids' ? :'g4'), 'and is not counted again');
select is((select count(*)::int from public.api_keys where mandate_id is not null and suspended_at is not null), 0,
          'mandate keys are never suspended (their mandate''s pause stops them)');
select ok((select revoked_at is null from public.api_keys where id = :'km1'), 'nor revoked');
select is((select format('%s|%s|%s', severity, action_taken, (detail ->> 'suspended_keys')::int = :'n_live'::int)
             from public.sentinel_events where id = (:'ks'::jsonb ->> 'event_id')::bigint),
          'critical|kill_switch|t', 'the critical event carries the suspended-key count');
select ok((select detail -> 'key_ids' ? :'g1' and detail -> 'key_ids' ? :'g2'
             from public.sentinel_events where id = (:'ks'::jsonb ->> 'event_id')::bigint),
          'and the ids');
select matches((select detail ->> 'summary' from public.sentinel_events where id = (:'ks'::jsonb ->> 'event_id')::bigint),
               'chave\(s\) global\(is\) suspensa\(s\)', 'and its summary (what the alert says) names the keys');
select is((select count(*)::int from public.audit_log
            where action = 'kill_switch' and actor_kind = 'owner' and reason = '099 drill'
              and (metadata ->> 'suspended_keys')::int = :'n_live'::int and metadata -> 'key_ids' ? :'g1'), 1,
          'one kill_switch audit row with the count and the ids');

-- 2. a suspended key is refused like a revoked one -------------------------------------------------------------
select is(public.mandate_authorize(:'h_g1', 'project.read', :'proj') ->> 'reason', 'key_suspended',
          'mandate_authorize: a suspended global key is key_suspended');
select is(public.mandate_authorize(:'h_g1', 'project.read', :'proj') ->> 'key_prefix', 'gsk_tgk1',
          'and names the key by its prefix (for the audit row)');
select is(tests.value_as('service_role', format(
  $$select public.agent_mcp_session(%L, 'mcp.initialize', true) ->> 'reason'$$, :'h_g1')),
  'key_suspended', 'MCP session: a suspended global key is refused (key_suspended)');
select ok(exists (select 1 from public.audit_log where actor_kind = 'agent' and action = 'mcp.initialize'
                   and outcome = 'refused' and reason = 'key_suspended' and actor_key_prefix = 'gsk_tgk1'),
          'and the refusal is audited');
select is(public.mandate_authorize(:'h_g3', 'project.read', :'proj') ->> 'reason', 'key_revoked',
          'a revoked key stays key_revoked');
update public.api_keys set suspended_at = now() where id = :'g3';
select is(public.mandate_authorize(:'h_g3', 'project.read', :'proj') ->> 'reason', 'key_revoked',
          'revoked wins over suspended (the final state is the answer)');
update public.api_keys set suspended_at = null where id = :'g3';

-- A mandate key suspended by hand (the column applies to every key): refused before its mandate.
update public.mandates set status = 'active' where id = :'m1';
select is(public.agent_key_check(:'h_m1') ->> 'ok', 'true', 'the resumed mandate''s key passes agent_key_check');
update public.api_keys set suspended_at = now() where id = :'km1';
select is(public.mandate_authorize(:'h_m1', 'project.read', :'proj') ->> 'reason', 'key_suspended',
          'mandate_authorize: a suspended mandate key is key_suspended');
select is(public.agent_key_check(:'h_m1') ->> 'reason', 'key_suspended',
          'agent_key_check (044, the MCP and hooks key check) refuses it');
select is(public.agent_grant_check(:'h_m1', 'project.read') ->> 'reason', 'key_suspended',
          'agent_grant_check refuses it');
select is(tests.value_as('service_role', format(
  $$select public.agent_project_get(%L, %L) ->> 'reason'$$, :'h_m1', :'proj')),
  'key_suspended', 'an MCP read (agent_project_get) is refused');
select is(tests.value_as('service_role', format(
  $$select public.agent_session_event(p_key_hash => %L, p_event => 'session_start', p_session_id => 'gkey-1') ->> 'reason'$$,
  :'h_m1')), 'key_suspended', 'the Claude Code hooks RPC (agent_session_event) is refused');
select is((select count(*)::int from public.agent_sessions where mandate_id = :'m1'), 0, 'and no session was recorded');
update public.api_keys set suspended_at = null where id = :'km1';
select is(public.mandate_authorize(:'h_m1', 'project.read', :'proj') ->> 'ok', 'true',
          'cleared again, the mandate key works');

-- 3. global_keys_resume ---------------------------------------------------------------------------------------
select is(tests.sqlstate_as('anon', $$select public.global_keys_resume()$$), '42501', 'global_keys_resume: anon refused');
select is(tests.sqlstate_as('service_role', $$select public.global_keys_resume()$$), '42501',
          'global_keys_resume: server code (service_role) refused');
select is(tests.sqlstate_as('torrelume_sentinel', $$select public.global_keys_resume()$$), '42501',
          'global_keys_resume: the sentinel cannot (it never grants)');
select is(tests.sqlstate_as('torrelume_gateway', $$select public.global_keys_resume()$$), '42501',
          'global_keys_resume: nor the gateway role');
select is(tests.error_as('authenticated', $$select public.global_keys_resume()$$, tests.claims(:'viewer_id')),
          '42501 global_keys_resume: an admin session is required', 'global_keys_resume: a signed-in non-admin is refused');
select ok((select suspended_at is not null from public.api_keys where id = :'g1'), 'and nothing was resumed');
select is((select count(*)::int from public.audit_log where action = 'global_keys.resume'), 0,
          'and no audit row came from a refused caller');

select is(tests.value_as('authenticated', format('select public.global_keys_resume(%L)::text', repeat('x', 501)),
                         tests.claims(:'admin_id'))::jsonb ->> 'reason', 'invalid_note',
          'a note over 500 characters is refused');
select is((select count(*)::int from public.audit_log
            where action = 'global_keys.resume' and outcome = 'refused' and reason = 'invalid_note' and actor_kind = 'owner'), 1,
          'and that refusal is audited');
select ok((select suspended_at is not null from public.api_keys where id = :'g1'), 'and nothing was resumed');

-- One mandate key suspended by hand, to show global_keys_resume leaves mandate keys alone.
update public.api_keys set suspended_at = now() where id = :'km1';
select count(*)::int as n_susp from public.api_keys
 where mandate_id is null and revoked_at is null and suspended_at is not null \gset
select tests.value_as('authenticated', $$select public.global_keys_resume('back after the 099 drill')::text$$,
                      tests.claims(:'admin_id')) as gr \gset
select is(:'gr'::jsonb ->> 'ok', 'true', 'the admin resumes the global keys');
select is((:'gr'::jsonb ->> 'resumed')::int, :'n_susp'::int, 'resumed = every suspended live global key');
select ok(:'gr'::jsonb -> 'key_ids' ? :'g1' and :'gr'::jsonb -> 'key_ids' ? :'g2' and :'gr'::jsonb -> 'key_ids' ? :'g4',
          'the ones the switch suspended and the one suspended before');
select is((select count(*)::int from public.api_keys
            where mandate_id is null and revoked_at is null and suspended_at is not null), 0,
          'no live global key is suspended afterwards');
select ok((select suspended_at is not null from public.api_keys where id = :'km1'),
          'a mandate key is not touched (only global keys)');
select ok((select revoked_at is not null from public.api_keys where id = :'g3'), 'a revoked key stays revoked');
select is((select format('%s|%s|%s|%s', outcome, actor_kind, (metadata ->> 'resumed')::int = :'n_susp'::int, metadata ->> 'note')
             from public.audit_log where action = 'global_keys.resume' and outcome = 'allowed'),
          'allowed|owner|t|back after the 099 drill', 'one global_keys.resume row: the owner, the count, the note');
select is(public.mandate_authorize(:'h_g1', 'project.read', :'proj') ->> 'reason', 'no_mandate',
          'the global key is back to what it was before the switch');
select is(tests.value_as('authenticated', $$select public.global_keys_resume() ->> 'resumed'$$, tests.claims(:'admin_id')),
          '0', 'a second resume finds nothing to do (and still succeeds)');
update public.api_keys set suspended_at = null where id = :'km1';
select count(*)::int as n_live2 from public.api_keys
 where mandate_id is null and revoked_at is null and suspended_at is null \gset
select is(tests.value_as('authenticated', $$select (public.kill_switch(null) ->> 'suspended_keys')$$, tests.claims(:'admin_id'))::int,
          :'n_live2'::int, 'a second kill switch suspends them again (the pre-suspended one too, now live)');

-- 4. mandate_rotate_key ("New key") ------------------------------------------------------------------------
update public.mandates set status = 'active' where id in (:'m_rot', :'m_other');
select tests.sha256(tests.mint(:'m_rot', :'admin_id')) as h_r1 \gset
select tests.sha256(tests.mint(:'m_rot', :'admin_id')) as h_r2 \gset
select tests.sha256(tests.mint(:'m_other', :'admin_id')) as h_o1 \gset
select id as r1 from public.api_keys where key_hash = :'h_r1' \gset
select id as r2 from public.api_keys where key_hash = :'h_r2' \gset

select is(tests.sqlstate_as('anon', format('select public.mandate_rotate_key(%L)', :'m_rot')), '42501',
          'mandate_rotate_key: anon refused');
select is(tests.sqlstate_as('service_role', format('select public.mandate_rotate_key(%L)', :'m_rot')), '42501',
          'mandate_rotate_key: service_role refused');
select is(tests.sqlstate_as('torrelume_sentinel', format('select public.mandate_rotate_key(%L)', :'m_rot')), '42501',
          'mandate_rotate_key: the sentinel refused');
select is(tests.sqlstate_as('torrelume_gateway', format('select public.mandate_rotate_key(%L)', :'m_rot')), '42501',
          'mandate_rotate_key: the gateway role refused');
select is(tests.error_as('authenticated', format('select public.mandate_rotate_key(%L)', :'m_rot'), tests.claims(:'viewer_id')),
          '42501 mandate_rotate_key: an admin session is required', 'mandate_rotate_key: a signed-in non-admin is refused');
select is((select count(*)::int from public.api_keys where mandate_id = :'m_rot' and revoked_at is null), 2,
          'and both keys still work');

select tests.value_as('authenticated', format('select public.mandate_rotate_key(%L)::text', :'m_rot'),
                      tests.claims(:'admin_id')) as rot \gset
select ok(:'rot'::jsonb ->> 'key' ~ '^gsk_[A-Za-z0-9_-]{32}$', 'the new key is a gsk_ key, returned once');
select ok(:'rot'::jsonb ?& array['id', 'key', 'prefix', 'name', 'mandate_id', 'agent_id', 'expires_at'],
          'mint_mandate_key''s result shape');
select is((:'rot'::jsonb ->> 'revoked')::int, 2, 'revoked = the two previous keys');
select is((select array_agg(x::uuid order by x::uuid) from jsonb_array_elements_text(:'rot'::jsonb -> 'revoked_key_ids') x),
          (select array_agg(id order by id) from public.api_keys where id in (:'r1', :'r2')),
          'revoked_key_ids are those two');
select is(public.mandate_authorize(:'h_r1', 'project.read', :'proj') ->> 'reason', 'key_revoked', 'the first old key is refused');
select is(public.mandate_authorize(:'h_r2', 'project.read', :'proj') ->> 'reason', 'key_revoked', 'the second too');
select is(public.agent_key_check(tests.sha256(:'rot'::jsonb ->> 'key')) ->> 'ok', 'true', 'the new key works');
select is((select count(*)::int from public.api_keys where mandate_id = :'m_rot' and revoked_at is null), 1,
          'exactly one live key on the mandate');
select is(public.agent_key_check(:'h_o1') ->> 'ok', 'true', 'another mandate''s key is untouched');
select is((select format('%s|%s|%s|%s', outcome, actor_kind, (metadata ->> 'revoked')::int, metadata ->> 'key_prefix')
             from public.audit_log where action = 'mandate.key_rotate' and resource = 'mandate:' || :'m_rot'),
          'allowed|owner|2|' || (:'rot'::jsonb ->> 'prefix'), 'one mandate.key_rotate row: the owner, 2 revoked, the new prefix');
select is((select count(*)::int from public.audit_log
            where action = 'mandate.key_mint' and resource = 'api_key:' || (:'rot'::jsonb ->> 'id')), 1,
          'and mint_mandate_key''s own key_mint row for the new key');

-- Atomic: a mandate that cannot mint keeps its old keys.
select is(tests.sqlstate_as('authenticated', format('select public.mandate_rotate_key(%L)', :'m_paused'), tests.claims(:'admin_id')),
          '22023', 'a paused mandate cannot rotate (mint_mandate_key refuses it)');
select is((select count(*)::int from public.api_keys where mandate_id = :'m_paused' and revoked_at is null), 1,
          'and its key was not revoked (the whole call rolled back)');
select is((select count(*)::int from public.audit_log where action = 'mandate.key_rotate' and resource = 'mandate:' || :'m_paused'), 0,
          'and no rotate row was written');
select is(tests.sqlstate_as('authenticated', format('select public.mandate_rotate_key(%L)', gen_random_uuid()), tests.claims(:'admin_id')),
          'P0002', 'an unknown mandate: P0002 (mint_mandate_key''s answer)');

-- 5. every global key created is audited -------------------------------------------------------------------------
select is(tests.sqlstate_as('authenticated',
  $$insert into public.api_keys (name, key_hash, key_prefix, scopes)
    values ('n8n:test-099', repeat('9', 64), 'gsk_9999', '{ingest}')$$, tests.claims(:'admin_id')),
  '00000', 'the admin session creates a global key (src/actions/settings.ts)');
select is((select format('%s|%s|%s|%s|%s', a.outcome, a.actor_kind, a.metadata ->> 'name', a.metadata ->> 'key_prefix',
                         a.metadata ->> 'bypasses_mandates')
             from public.audit_log a join public.api_keys k on a.resource = 'api_key:' || k.id
            where k.key_hash = repeat('9', 64) and a.action = 'api_key.global_create'),
          'allowed|owner|n8n:test-099|gsk_9999|true', 'one api_key.global_create row as the owner (name, prefix, bypasses mandates)');
select is((select a.metadata -> 'scopes' from public.audit_log a join public.api_keys k on a.resource = 'api_key:' || k.id
            where k.key_hash = repeat('9', 64) and a.action = 'api_key.global_create'),
          '["ingest"]'::jsonb, 'with its scopes');
select is((select count(*)::int from public.audit_log where action = 'api_key.global_create' and resource = 'api_key:' || :'g1'
             and actor_kind = 'system'), 1, 'a key written by a SQL session (this file''s fixture) is audited as system');
select is((select count(*)::int from public.audit_log a join public.api_keys k on a.resource = 'api_key:' || k.id
            where k.mandate_id is not null and a.action = 'api_key.global_create'), 0,
          'mandate keys do not fire it (mint_mandate_key audits them)');
select is((select count(*)::int from public.audit_log a
            where a.action = 'api_key.global_create' and a.metadata ->> 'key_hash' is not null), 0,
          'the row never carries the hash');

-- 6. §4b of the hardening script -----------------------------------------------------------------------------
select is(torrelume_guard.check_hardening(), 'ok', 'harden self-check: ok with 080 and 081 applied');
select is((select count(*)::int from torrelume_guard.public_execute_violations()), 0,
          'no function in public is executable outside the allowlist');
create temp table gk_fns (sig regprocedure primary key, want text[] not null) on commit drop;
insert into gk_fns values
  ('public.kill_switch(text)', '{authenticated}'),
  ('public.global_keys_resume(text)', '{authenticated}'),
  ('public.mandate_rotate_key(uuid, text)', '{authenticated}'),
  ('public.api_keys_audit_global_create()', '{}'),
  ('public.mandate_authorize(text, public.mandate_capability, uuid)', '{}');
select is(coalesce((select array_agg(r order by r)
                      from unnest(array['anon', 'authenticated', 'torrelume_gateway', 'torrelume_sentinel',
                                        'public', 'service_role']) r
                     where has_function_privilege(r, f.sig, 'EXECUTE')), '{}'),
          f.want, f.sig::text || ': executable by exactly ' || f.want::text || ' after harden')
  from gk_fns f
 order by f.sig::text;
grant execute on function public.global_keys_resume(text) to anon;
select is(torrelume_guard.repair_public_execute(), 1, 'a stray grant of global_keys_resume to anon is revoked by the repair');
select ok(has_function_privilege('authenticated', 'public.global_keys_resume(text)', 'EXECUTE')
          and has_function_privilege('authenticated', 'public.mandate_rotate_key(uuid, text)', 'EXECUTE'),
          'authenticated keeps both (allowlisted)');

select * from finish();
rollback;
