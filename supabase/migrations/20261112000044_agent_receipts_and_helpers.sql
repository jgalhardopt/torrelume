-- ADR-0021 D1–D3, D6 · ADR-0012 (idempotency) · docs/01-DATA-MODEL.md §9.14.10
--
-- torrelume MCP server, part 2 of 4: idempotency receipts and the internal helpers 045/046 share.
--
-- Receipts. ADR-0012 made every ingest write safe to retry: the same idempotency key with the same
-- body answers the first result again (`replayed: true`), with a different body it is refused. The
-- MCP write tools (task_create, task_comment, report_attach, approval_request) keep that promise
-- with one table instead of four column conventions. Keys are scoped to the **mandate**: two agents
-- (or one agent under two mandates) never see each other's receipts, so a guessed key cannot return
-- someone else's task id. `tasks.idempotency_key` (ingest's own, globally unique) is left alone, so
-- an ingest caller cannot collide with an MCP key either.
--
-- The receipt is written in the same transaction as the write it describes, after it: a concurrent
-- duplicate blocks on the primary key until the first commits, gets unique_violation, its
-- subtransaction (the duplicate write) rolls back, and it answers the first result as a replay.
--
-- Helpers. All `security invoker` with `set search_path = ''` and EXECUTE revoked from everyone:
-- they run only inside the security-definer RPCs of 045/046, as the function owner.

-- 1. receipts -------------------------------------------------------------------------------------------
create table if not exists public.agent_receipts (
  -- Cascade: mandates are never deleted by any application role (no DELETE grant, 039); if one is
  -- removed by hand, its receipts mean nothing any more.
  mandate_id      uuid not null references public.mandates(id) on delete cascade,
  idempotency_key text not null check (char_length(idempotency_key) between 8 and 128),
  action          text not null
    check (action in ('task.create', 'task.comment', 'report.attach', 'approval.request')),
  -- sha256 of the normalised input (agent_sha256); same key + different input = conflict.
  input_sha256    text not null check (input_sha256 ~ '^[0-9a-f]{64}$'),
  -- The success payload the first call returned (ids only), replayed verbatim.
  result          jsonb not null
    check (jsonb_typeof(result) = 'object' and octet_length(result::text) <= 4096),
  created_at      timestamptz not null default now(),
  primary key (mandate_id, idempotency_key)
);

comment on table public.agent_receipts is
  'One row per idempotent MCP write (ADR-0012, ADR-0021 D6): (mandate, key) → action, input hash, first result. Written only by the agent_* RPCs, in the write''s own transaction.';

alter table public.agent_receipts enable row level security;
revoke all on public.agent_receipts from public, anon, authenticated, service_role;
grant select on public.agent_receipts to authenticated;

drop policy if exists admin_read on public.agent_receipts;
create policy admin_read on public.agent_receipts
  for select to authenticated
  using (public.is_admin());

-- 2. authorisation wrappers -------------------------------------------------------------------------------
-- mandate_authorize (042) is the one decision point. It checks key → mandate → status → expiry →
-- agent → capability → project, in that order, and that order is what these wrappers rely on
-- (pinned by supabase/tests/080-mcp.test.sql, so a change to 042 fails the suite):
--   * agent_key_check: with no capability, `capability_missing` is the first grant-level answer,
--     so it means "every key-level check passed";
--   * agent_grant_check: with a capability and no project, `project_not_in_mandate` means "the key
--     is fine and holds the capability".
create or replace function public.agent_key_check(p_key_hash text)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v jsonb := public.mandate_authorize(p_key_hash, null, null);
begin
  if v ->> 'reason' = 'capability_missing' then
    return (v - 'reason') || jsonb_build_object('ok', true);
  end if;
  return v;
end;
$$;

comment on function public.agent_key_check(text) is
  'Internal: mandate_authorize without capability or project, i.e. only the key-level checks (unknown/revoked key, no mandate, mandate not active or expired, agent inactive).';

create or replace function public.agent_grant_check(
  p_key_hash   text,
  p_capability public.mandate_capability
) returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  v jsonb := public.mandate_authorize(p_key_hash, p_capability, null);
begin
  if p_capability is not null and v ->> 'reason' = 'project_not_in_mandate' then
    return (v - 'reason') || jsonb_build_object('ok', true);
  end if;
  return v;
end;
$$;

comment on function public.agent_grant_check(text, public.mandate_capability) is
  'Internal: mandate_authorize for a capability without a project (key-level checks + capability).';

-- 3. audit ------------------------------------------------------------------------------------------------------
-- One row as actor `agent`, named by whatever the authorisation step learned (prefix, mandate,
-- agent; nothing for an unknown key), written through append_audit (042), the one writer server code
-- uses, so any check the audit path gains applies here too. The prefix and request id are dropped
-- rather than failing the insert if they do not fit audit_log's checks, so a refusal is never lost
-- to its own bookkeeping.
create or replace function public.agent_audit(
  p_auth       jsonb,
  p_action     text,
  p_outcome    public.audit_outcome,
  p_reason     text,
  p_project_id uuid,
  p_resource   text,
  p_request_id text,
  p_metadata   jsonb default '{}'::jsonb,
  p_ip         inet default null
) returns void
language plpgsql
volatile
set search_path = ''
as $$
begin
  perform public.append_audit(
    p_actor_kind       => 'agent',
    p_action           => p_action,
    p_outcome          => p_outcome,
    p_actor_key_prefix => case when p_auth ->> 'key_prefix' ~ '^gsk_[A-Za-z0-9_-]{4}$'
                               then p_auth ->> 'key_prefix' end,
    p_actor_mandate_id => (p_auth ->> 'mandate_id')::uuid,
    p_actor_agent_id   => (p_auth ->> 'agent_id')::uuid,
    p_resource         => nullif(left(p_resource, 200), ''),
    p_project_id       => p_project_id,
    p_reason           => case when p_outcome = 'refused'
                               then coalesce(nullif(left(p_reason, 500), ''), 'refused') end,
    p_request_id       => case when char_length(p_request_id) between 1 and 128 then p_request_id end,
    p_ip               => p_ip,
    p_metadata         => coalesce(p_metadata, '{}'::jsonb)
  );
end;
$$;

comment on function public.agent_audit(jsonb, text, public.audit_outcome, text, uuid, text, text, jsonb, inet) is
  'Internal: one audit_log row as actor agent for an MCP RPC (allowed or refused).';

-- 4. input helpers -----------------------------------------------------------------------------------------------
-- jsonb's text form is canonical (keys sorted, whitespace fixed), so equal inputs hash equal.
create or replace function public.agent_sha256(p_input jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(extensions.digest(p_input::text, 'sha256'), 'hex');
$$;

comment on function public.agent_sha256(jsonb) is
  'Internal: sha256 hex of a jsonb value''s canonical text (idempotency input hash).';

-- ISO-8601 with a time and an offset, nothing else: no 'now', 'infinity', 'epoch' or bare dates.
create or replace function public.agent_parse_ts(p_value text)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_value is null
     or p_value !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$' then
    return null;
  end if;
  return p_value::timestamptz;
exception when others then
  return null;
end;
$$;

comment on function public.agent_parse_ts(text) is
  'Internal: an ISO-8601 timestamp with offset, or null when the text is anything else.';

-- 5. receipts lookup ---------------------------------------------------------------------------------------------
-- null: the key is new. {ok:true, …first result…, replayed:true}: same action and input.
-- {ok:false, reason:'idempotency_conflict'}: the key was used for something else.
create or replace function public.agent_receipt_replay(
  p_mandate_id uuid,
  p_key        text,
  p_action     text,
  p_sha256     text
) returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  r public.agent_receipts%rowtype;
begin
  if p_key is null then
    return null;
  end if;
  select * into r from public.agent_receipts where mandate_id = p_mandate_id and idempotency_key = p_key;
  if not found then
    return null;
  end if;
  if r.action <> p_action or r.input_sha256 <> p_sha256 then
    return jsonb_build_object('ok', false, 'reason', 'idempotency_conflict');
  end if;
  return jsonb_build_object('ok', true) || r.result || jsonb_build_object('replayed', true);
end;
$$;

comment on function public.agent_receipt_replay(uuid, text, text, text) is
  'Internal: replay ({ok:true,…,replayed:true}), conflict ({ok:false, reason:idempotency_conflict}) or null for an unseen (mandate, key).';

-- 6. a task as an agent sees it ----------------------------------------------------------------------------------
-- Summary fields always; with p_detail the two bodies too, each cut at p_body_max characters and
-- named in `truncated` when cut. The assignee is its slug, never an internal id. Takes the row as
-- jsonb (`to_jsonb(t)`): a function whose argument is a table's row type would be published by
-- PostgREST as a computed column of `tasks`.
create or replace function public.agent_task_json(
  p_task     jsonb,
  p_detail   boolean default false,
  p_body_max integer default 4000
) returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_task -> 'id',
    'title', p_task -> 'title',
    'status', p_task -> 'status',
    'priority', p_task -> 'priority',
    'is_ai_blocker', p_task -> 'is_ai_blocker',
    'deadline_at', p_task -> 'deadline_at',
    'assignee', (select a.slug from public.agents a where a.id = (p_task ->> 'assignee_id')::uuid),
    'parent_task_id', p_task -> 'parent_task_id',
    'external_ref', p_task -> 'external_ref',
    'origin', p_task -> 'origin',
    'source', p_task -> 'source',
    'created_at', p_task -> 'created_at',
    'updated_at', p_task -> 'updated_at',
    'completed_at', p_task -> 'completed_at'
  ) || case when coalesce(p_detail, false) then jsonb_build_object(
    'description_md', left(p_task ->> 'description_md', p_body_max),
    'result_md', left(p_task ->> 'result_md', p_body_max),
    'truncated', to_jsonb(array_remove(array[
      case when char_length(p_task ->> 'description_md') > p_body_max then 'description_md' end,
      case when char_length(p_task ->> 'result_md') > p_body_max then 'result_md' end
    ], null))
  ) else '{}'::jsonb end;
$$;

comment on function public.agent_task_json(jsonb, boolean, integer) is
  'Internal: the task fields an MCP caller sees, from to_jsonb(task) (bodies only with p_detail, cut at p_body_max).';

-- 7. grants -------------------------------------------------------------------------------------------------------
revoke all on function public.agent_key_check(text) from public, anon, authenticated, service_role;
revoke all on function public.agent_grant_check(text, public.mandate_capability)
  from public, anon, authenticated, service_role;
revoke all on function public.agent_audit(jsonb, text, public.audit_outcome, text, uuid, text, text, jsonb, inet)
  from public, anon, authenticated, service_role;
revoke all on function public.agent_sha256(jsonb) from public, anon, authenticated, service_role;
revoke all on function public.agent_parse_ts(text) from public, anon, authenticated, service_role;
revoke all on function public.agent_receipt_replay(uuid, text, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.agent_task_json(jsonb, boolean, integer)
  from public, anon, authenticated, service_role;
