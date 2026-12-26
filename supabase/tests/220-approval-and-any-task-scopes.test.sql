-- Migration 20261226000120: `approvals` records the key and agent that filed a request, the
-- RPC reads them from p_task and stores null without them, deleting a key or an agent keeps the
-- approval, the RPC is still service_role only, and a mandate key still cannot hold a scope.
begin;
set local search_path = tests, public, extensions;
select plan(12);

select tests.make_agent('as-dev') as agent_id \gset
insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id)
values ('hermes:as-dev', tests.sha256('gsk_asdev'), 'gsk_asde', '{ingest,agent:act,approvals:decide,tasks:any}', :'agent_id')
returning id as key_id \gset

-- 1. shape --------------------------------------------------------------------------------------------------
select is((select string_agg(column_name || ':' || is_nullable, ',' order by column_name)
             from information_schema.columns
            where table_schema = 'public' and table_name = 'approvals'
              and column_name in ('requested_by_key_id', 'requested_by_agent_id')),
          'requested_by_agent_id:YES,requested_by_key_id:YES', 'both columns exist and are nullable');

-- 2. the RPC stores who asked --------------------------------------------------------------------------------
select public.ingest_approval_request(
  jsonb_build_object('title', 'Deploy?', 'source', 'hermes:as-dev',
                     'requested_by_key_id', :'key_id', 'requested_by_agent_id', :'agent_id'),
  'Deploy?', '["approve","reject"]'::jsonb, 'hermes:as-dev', '{}'::jsonb, null, null, null) as asked \gset
select is((select requested_by_key_id::text from public.approvals
            where id = (:'asked'::jsonb ->> 'approval_id')::uuid),
          :'key_id', 'the key that asked is on the approval');
select is((select requested_by_agent_id::text from public.approvals
            where id = (:'asked'::jsonb ->> 'approval_id')::uuid),
          :'agent_id', 'and its agent');
select is((select decision::text from public.approvals where id = (:'asked'::jsonb ->> 'approval_id')::uuid),
          'pending', 'the request is pending');
select is((select payload ->> 'approval_id' from public.task_events
            where task_id = (:'asked'::jsonb ->> 'task_id')::uuid and type = 'created'),
          :'asked'::jsonb ->> 'approval_id', 'the created event still carries the approval id');

-- An app from before that migration, and the MCP path, send neither id.
select public.ingest_approval_request(
  jsonb_build_object('title', 'Old app?', 'source', 'agent:as-dev'),
  'Old app?', '["approve"]'::jsonb, 'agent:as-dev', '{}'::jsonb, null, null, null) as plain \gset
select is((select requested_by_key_id is null and requested_by_agent_id is null from public.approvals
            where id = (:'plain'::jsonb ->> 'approval_id')::uuid),
          true, 'without the ids both columns stay null');
select is((select source from public.tasks where id = (:'plain'::jsonb ->> 'task_id')::uuid),
          'agent:as-dev', 'and tasks.source still names who asked');

-- 3. the approval outlives the key and the agent ---------------------------------------------------------------
delete from public.api_keys where id = :'key_id';
select is((select requested_by_key_id is null from public.approvals
            where id = (:'asked'::jsonb ->> 'approval_id')::uuid),
          true, 'deleting the key keeps the approval, without the key id');
delete from public.agents where id = :'agent_id';
select is((select requested_by_agent_id is null from public.approvals
            where id = (:'asked'::jsonb ->> 'approval_id')::uuid),
          true, 'deleting the agent keeps the approval, without the agent id');

-- 4. privileges -------------------------------------------------------------------------------------------------
select is((select string_agg(r, ',') from unnest(array['anon', 'authenticated', 'service_role']) r
            where has_function_privilege(r, 'public.ingest_approval_request(jsonb,text,jsonb,text,jsonb,uuid,text,jsonb)', 'EXECUTE')),
          'service_role', 'only service_role may file through the RPC');
select is((select prosecdef and proconfig @> array['search_path=public'] from pg_proc
            where oid = 'public.ingest_approval_request(jsonb,text,jsonb,text,jsonb,uuid,text,jsonb)'::regprocedure),
          true, 'the RPC is security definer with a fixed search_path');
select is((select count(*)::int from public.api_keys
            where mandate_id is not null and scopes && '{approvals:decide,tasks:any}'), 0,
          'no mandate key holds one of the new scopes');

select * from finish();
rollback;
