-- ADR-0021 D1–D4, D6 · docs/01-DATA-MODEL.md §9.14.7
--
-- Agent workspace, part 6 of 6: the functions. Every one is `security definer` with
-- `set search_path = ''` and fully qualified names, and every one starts with EXECUTE revoked from
-- PUBLIC, anon, authenticated and service_role (Supabase's default privileges grant all three on a
-- new function, and `revoke … from public` does not undo that: the lesson of 000012),
-- then granted to exactly the role that needs it:
--
--   function                 who may call it                   what it does
--   mandate_authorize        nobody (internal)                 key hash + capability + project → allowed?
--   mint_mandate_key         authenticated (is_admin)          new gsk_ key for an active mandate, shown once
--   record_usage             torrelume_gateway, sentinel        one usage_ledger row; source bound to the login
--   append_audit             service_role                      one audit_log row for owner / agent / system
--   sentinel_pause_mandate   torrelume_sentinel                 active → paused (never anything else)
--   sentinel_revoke_mandate  torrelume_sentinel                 active/paused/expired → revoked (+ its keys)
--   agent_set_phase          service_role                      phase change for a mandate key, audited
--   mandate_spend            service_role, gateway, sentinel   € on the api meter, this day/month
--   expire_mandates          service_role (+ pg_cron)          active/paused past expires_at → expired
--
-- Nothing here can create, widen or re-activate a mandate: that is the owner's admin session (RLS, 039).
--
-- Keys are passed as their sha256 (`api_keys.key_hash`), never as plaintext: the app has verified
-- the bearer key already (src/lib/auth/api-keys.ts) and holds the hash, and a plaintext argument
-- would land in any statement log.
--
-- Refusals by agent_set_phase are *returned* ({"ok": false, "reason": …}) rather than raised, so the
-- refused audit row it writes survives (an exception would roll it back): D2 logs refused calls too.

-- 1. mandate_authorize (internal) -------------------------------------------------------------------
-- The one place that decides "may this key do this on this project". Used by agent_set_phase and by the
-- MCP server's RPCs (045, 046). The order of the checks is deliberate: the project is looked at last, and
-- an out-of-scope project and an unknown one give the same answer, so a key cannot probe which projects
-- exist.
create or replace function public.mandate_authorize(
  p_key_hash   text,
  p_capability public.mandate_capability,
  p_project_id uuid
) returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  k public.api_keys%rowtype;
  m public.mandates%rowtype;
  a public.agents%rowtype;
  v_out jsonb;
begin
  if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'reason', 'unknown_key');
  end if;

  select * into k from public.api_keys where key_hash = p_key_hash;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'unknown_key');
  end if;
  v_out := jsonb_build_object('key_id', k.id, 'key_prefix', k.key_prefix, 'mandate_id', k.mandate_id);

  if k.revoked_at is not null then
    return v_out || jsonb_build_object('ok', false, 'reason', 'key_revoked');
  end if;
  if k.mandate_id is null then
    return v_out || jsonb_build_object('ok', false, 'reason', 'no_mandate');
  end if;

  select * into m from public.mandates where id = k.mandate_id;
  v_out := v_out || jsonb_build_object('agent_id', m.agent_id);
  if m.status <> 'active' then
    return v_out || jsonb_build_object('ok', false, 'reason', 'mandate_' || m.status::text);
  end if;
  if m.expires_at <= now() then
    return v_out || jsonb_build_object('ok', false, 'reason', 'mandate_expired');
  end if;

  select * into a from public.agents where id = m.agent_id;
  v_out := v_out || jsonb_build_object('agent_slug', a.slug);
  if not a.active then
    return v_out || jsonb_build_object('ok', false, 'reason', 'agent_inactive');
  end if;

  if p_capability is null or not (p_capability = any (m.capabilities)) then
    return v_out || jsonb_build_object('ok', false, 'reason', 'capability_missing');
  end if;
  if p_project_id is null or not (p_project_id = any (m.project_ids))
     or not exists (select 1 from public.projects p where p.id = p_project_id) then
    return v_out || jsonb_build_object('ok', false, 'reason', 'project_not_in_mandate');
  end if;

  return v_out || jsonb_build_object('ok', true);
end;
$$;

comment on function public.mandate_authorize(text, public.mandate_capability, uuid) is
  'Internal: {ok, reason?, key_id, key_prefix, mandate_id, agent_id, agent_slug} for a key hash, a capability and a project. Reasons: unknown_key, key_revoked, no_mandate, mandate_paused/revoked/expired, agent_inactive, capability_missing, project_not_in_mandate. No grants: called by other definer functions only.';

-- 2. mint_mandate_key ----------------------------------------------------------------------------------
-- Same format and storage as src/lib/crypto/tokens.ts + hash.ts: `gsk_` + 24 random bytes as 32
-- base64url characters (no padding), sha256 hex in key_hash, the first 8 characters in key_prefix.
create or replace function public.mint_mandate_key(
  p_mandate_id uuid,
  p_name       text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  m      public.mandates%rowtype;
  v_slug text;
  v_name text;
  v_key  text;
  v_id   uuid;
begin
  if not public.is_admin() then
    raise exception 'mint_mandate_key: an admin session is required' using errcode = '42501';
  end if;

  select * into m from public.mandates where id = p_mandate_id for update;
  if not found then
    raise exception 'mint_mandate_key: unknown mandate %', p_mandate_id using errcode = 'P0002';
  end if;
  if m.status <> 'active' or m.expires_at <= now() then
    raise exception 'mint_mandate_key: mandate % is % (keys come only from an active, unexpired mandate)',
      m.id, case when m.status = 'active' then 'past its expiry' else m.status::text end
      using errcode = '22023';
  end if;

  select a.slug into v_slug from public.agents a where a.id = m.agent_id and a.active;
  if not found then
    raise exception 'mint_mandate_key: the mandate''s agent is inactive' using errcode = '22023';
  end if;

  v_name := coalesce(nullif(btrim(p_name), ''), 'mandate:' || v_slug || coalesce(':' || m.role::text, ''));
  if char_length(v_name) > 100 then
    raise exception 'mint_mandate_key: name longer than 100 characters' using errcode = '22023';
  end if;

  v_key := 'gsk_' || translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/', '-_');

  perform set_config('torrelume.minting', 'on', true);       -- api_keys_mandate_keys_minted (039)
  insert into public.api_keys (name, key_hash, key_prefix, scopes, agent_id, mandate_id)
  values (v_name, encode(extensions.digest(v_key, 'sha256'), 'hex'), left(v_key, 8), '{}',
          m.agent_id, m.id)
  returning id into v_id;
  perform set_config('torrelume.minting', '', true);

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('owner', 'mandate.key_mint', 'api_key:' || v_id, 'allowed',
          jsonb_build_object('mandate_id', m.id, 'agent_id', m.agent_id, 'key_prefix', left(v_key, 8),
                             'name', v_name));

  -- The only time the plaintext exists outside the caller: it is not stored and not logged.
  return jsonb_build_object('id', v_id, 'key', v_key, 'prefix', left(v_key, 8), 'name', v_name,
                            'mandate_id', m.id, 'agent_id', m.agent_id, 'expires_at', m.expires_at);
end;
$$;

comment on function public.mint_mandate_key(uuid, text) is
  'Admin only (is_admin()): mints a gsk_ key for an active, unexpired mandate (scopes {}, agent and mandate set), audits it and returns {id, key, prefix, name, mandate_id, agent_id, expires_at}. The plaintext is returned once and never stored.';

-- 3. record_usage -------------------------------------------------------------------------------------
-- Each writer may only write its own kind of row, decided by the database login (session_user),
-- not by an argument it could choose:
--
--   session_user        may write source
--   torrelume_gateway    gateway                                   (per call, pulled from Bifrost's logs)
--   torrelume_sentinel   otel, claude_statusline, provider_report  (the sentinel's collectors)
--
-- Both roles are created without a login (037); they get one when their service is installed. Any other
-- session is refused. A row must also agree with its mandate (same agent, same meter, a project inside
-- its scope), carry no NaN, and be no older than 35 days and no more than 5 minutes ahead. A repeated
-- (source, external_id) with the same content is a duplicate (re-pulls are idempotent); with
-- different content it is refused, so a second sender can neither overwrite nor pre-empt a row.
create or replace function public.record_usage(
  p_source        public.usage_source,
  p_meter         public.usage_meter,
  p_provider      text,
  p_mandate_id    uuid default null,
  p_agent_id      uuid default null,
  p_project_id    uuid default null,
  p_model         text default null,
  p_input_tokens  bigint default 0,
  p_output_tokens bigint default 0,
  p_cached_tokens bigint default 0,
  p_cost_eur      numeric default 0,
  p_latency_ms    integer default null,
  p_outcome       public.usage_outcome default 'ok',
  p_five_hour_pct numeric default null,
  p_seven_day_pct numeric default null,
  p_resets_at     timestamptz default null,
  p_external_id   text default null,
  p_occurred_at   timestamptz default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  m        public.mandates%rowtype;
  v_agent  uuid := p_agent_id;
  v_at     timestamptz := coalesce(p_occurred_at, now());
  v_cost   numeric := coalesce(p_cost_eur, 0);
  v_id     bigint;
  v_row    public.usage_ledger%rowtype;
begin
  if p_source is null or p_meter is null then
    raise exception 'record_usage: source and meter are required' using errcode = '22023';
  end if;
  if not (
    (session_user = 'torrelume_gateway' and p_source = 'gateway')
    or (session_user = 'torrelume_sentinel' and p_source in ('otel', 'claude_statusline', 'provider_report'))
  ) then
    raise exception 'record_usage: session % may not write source %', session_user, p_source
      using errcode = '42501';
  end if;

  if v_cost = 'NaN'::numeric or p_five_hour_pct = 'NaN'::numeric or p_seven_day_pct = 'NaN'::numeric then
    raise exception 'record_usage: NaN is not a number' using errcode = '22023';
  end if;
  if v_at < now() - interval '35 days' or v_at > now() + interval '5 minutes' then
    raise exception 'record_usage: occurred_at % is outside [now - 35 days, now + 5 minutes]', v_at
      using errcode = '22023';
  end if;

  -- Every gateway call is made under a mandate; only the sentinel's samples may lack one
  -- (provider reports).
  if p_source = 'gateway' and p_mandate_id is null then
    raise exception 'record_usage: a gateway row needs its mandate' using errcode = '22023';
  end if;

  if p_mandate_id is not null then
    select * into m from public.mandates where id = p_mandate_id;
    if not found then
      raise exception 'record_usage: unknown mandate %', p_mandate_id using errcode = '23503';
    end if;
    if p_agent_id is not null and p_agent_id <> m.agent_id then
      raise exception 'record_usage: agent % does not hold mandate %', p_agent_id, p_mandate_id
        using errcode = '22023';
    end if;
    v_agent := m.agent_id;
    if p_meter <> m.meter then
      raise exception 'record_usage: mandate % is on the % meter, not %', p_mandate_id, m.meter, p_meter
        using errcode = '22023';
    end if;
    if p_project_id is not null and not (p_project_id = any (m.project_ids)) then
      raise exception 'record_usage: project % is outside mandate %', p_project_id, p_mandate_id
        using errcode = '22023';
    end if;
  end if;

  insert into public.usage_ledger (
    occurred_at, mandate_id, agent_id, project_id, meter, provider, model,
    input_tokens, output_tokens, cached_tokens, cost_eur, latency_ms, outcome,
    five_hour_pct, seven_day_pct, resets_at, source, external_id
  ) values (
    v_at, p_mandate_id, v_agent, p_project_id, p_meter, p_provider, p_model,
    coalesce(p_input_tokens, 0), coalesce(p_output_tokens, 0), coalesce(p_cached_tokens, 0),
    v_cost, p_latency_ms, coalesce(p_outcome, 'ok'),
    p_five_hour_pct, p_seven_day_pct, p_resets_at, p_source, p_external_id
  )
  on conflict (source, external_id) where external_id is not null do nothing
  returning id into v_id;

  if v_id is not null then
    return jsonb_build_object('id', v_id, 'duplicate', false);
  end if;

  -- Same (source, external_id): a re-pull of the same row is fine, a different row is not.
  select * into v_row from public.usage_ledger u
   where u.source = p_source and u.external_id = p_external_id;
  if v_row.mandate_id is distinct from p_mandate_id
     or v_row.agent_id is distinct from v_agent
     or v_row.project_id is distinct from p_project_id
     or v_row.meter is distinct from p_meter
     or v_row.provider is distinct from p_provider
     or v_row.model is distinct from p_model
     or v_row.input_tokens <> coalesce(p_input_tokens, 0)
     or v_row.output_tokens <> coalesce(p_output_tokens, 0)
     or v_row.cached_tokens <> coalesce(p_cached_tokens, 0)
     or v_row.cost_eur <> v_cost
     or v_row.outcome is distinct from coalesce(p_outcome, 'ok') then
    raise exception 'record_usage: % % is already recorded with different content (row %)',
      p_source, p_external_id, v_row.id using errcode = '23505';
  end if;
  return jsonb_build_object('id', v_row.id, 'duplicate', true);
end;
$$;

comment on function public.record_usage(public.usage_source, public.usage_meter, text, uuid, uuid, uuid, text, bigint, bigint, bigint, numeric, integer, public.usage_outcome, numeric, numeric, timestamptz, text, timestamptz) is
  'Gateway and sentinel only, source bound to session_user (torrelume_gateway: gateway; torrelume_sentinel: otel/claude_statusline/provider_report). Checks the mandate (agent, meter, project scope), NaN and the time window; appends one usage_ledger row and returns {id, duplicate}. A repeated (source, external_id) with different content is refused (23505).';

-- 4. append_audit --------------------------------------------------------------------------------------
-- For server code (the MCP server, the agent API and the owner's actions in the UI). It may write as
-- owner, agent or system, never as the sentinel or the gateway: those write their own rows through
-- their own functions, so a row saying "sentinel" always came from the sentinel's role.
create or replace function public.append_audit(
  p_actor_kind       public.audit_actor_kind,
  p_action           text,
  p_outcome          public.audit_outcome,
  p_actor_key_prefix text default null,
  p_actor_mandate_id uuid default null,
  p_actor_agent_id   uuid default null,
  p_resource         text default null,
  p_project_id       uuid default null,
  p_reason           text default null,
  p_request_id       text default null,
  p_ip               inet default null,
  p_metadata         jsonb default '{}'::jsonb
) returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_id bigint;
begin
  if p_actor_kind not in ('owner', 'agent', 'system') then
    raise exception 'append_audit: actor_kind % is written by its own service only', p_actor_kind
      using errcode = '42501';
  end if;

  insert into public.audit_log (
    actor_kind, actor_key_prefix, actor_mandate_id, actor_agent_id, action, resource, project_id,
    outcome, reason, request_id, ip, metadata
  ) values (
    p_actor_kind, p_actor_key_prefix, p_actor_mandate_id, p_actor_agent_id, p_action, p_resource,
    p_project_id, p_outcome, p_reason, p_request_id, p_ip, coalesce(p_metadata, '{}'::jsonb)
  )
  returning id into v_id;

  return v_id;
end;
$$;

comment on function public.append_audit(public.audit_actor_kind, text, public.audit_outcome, text, uuid, uuid, text, uuid, text, text, inet, jsonb) is
  'service_role only: appends one audit_log row as owner, agent or system and returns its id.';

-- 5. the sentinel's two levers --------------------------------------------------------------------------
-- Pause: active → paused only. Revoke: active / paused / expired → revoked (final; 039 revokes the
-- keys). Neither has a path to `active`, neither can widen anything, and both say why. The audit row
-- comes from the mandates trigger, attributed to the sentinel through torrelume.actor_kind.
create or replace function public.sentinel_pause_mandate(
  p_mandate_id uuid,
  p_reason     text
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_prev   text := current_setting('torrelume.actor_kind', true);
  v_status public.mandate_status;
begin
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'sentinel_pause_mandate: a reason is required' using errcode = '22023';
  end if;

  perform set_config('torrelume.actor_kind', 'sentinel', true);
  update public.mandates
     set status = 'paused', paused_reason = left(btrim(p_reason), 500)
   where id = p_mandate_id and status = 'active'
  returning status into v_status;
  perform set_config('torrelume.actor_kind', coalesce(v_prev, ''), true);

  if v_status is null then
    select m.status into v_status from public.mandates m where m.id = p_mandate_id;
    return jsonb_build_object('changed', false, 'mandate_id', p_mandate_id, 'status', v_status);
  end if;
  return jsonb_build_object('changed', true, 'mandate_id', p_mandate_id, 'status', v_status);
end;
$$;

comment on function public.sentinel_pause_mandate(uuid, text) is
  'torrelume_sentinel only: active → paused with a reason (ADR-0021 D4). Returns {changed, mandate_id, status}; anything not active is left alone.';

create or replace function public.sentinel_revoke_mandate(
  p_mandate_id uuid,
  p_reason     text
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_prev   text := current_setting('torrelume.actor_kind', true);
  v_status public.mandate_status;
begin
  if p_reason is null or btrim(p_reason) = '' then
    raise exception 'sentinel_revoke_mandate: a reason is required' using errcode = '22023';
  end if;

  perform set_config('torrelume.actor_kind', 'sentinel', true);
  update public.mandates
     set status = 'revoked', paused_reason = left(btrim(p_reason), 500)
   where id = p_mandate_id and status in ('active', 'paused', 'expired')
  returning status into v_status;
  perform set_config('torrelume.actor_kind', coalesce(v_prev, ''), true);

  if v_status is null then
    select m.status into v_status from public.mandates m where m.id = p_mandate_id;
    return jsonb_build_object('changed', false, 'mandate_id', p_mandate_id, 'status', v_status);
  end if;
  return jsonb_build_object('changed', true, 'mandate_id', p_mandate_id, 'status', v_status);
end;
$$;

comment on function public.sentinel_revoke_mandate(uuid, text) is
  'torrelume_sentinel only: active/paused/expired → revoked (final) with a reason (ADR-0021 D4); the mandate''s keys are revoked by the mandates trigger. Returns {changed, mandate_id, status}.';

-- 6. agent_set_phase -------------------------------------------------------------------------------------
-- The MCP `phase_set` tool calls this with the caller's key hash. Allowed: the phase (and
-- the note, when given) change, the history row is written by the projects trigger with the evidence
-- link and the mandate, and an `allowed` audit row is written here. Refused: nothing changes, a
-- `refused` audit row with the reason is written, and {ok: false, reason} is returned.
create or replace function public.agent_set_phase(
  p_key_hash     text,
  p_project_id   uuid,
  p_phase        public.project_phase,
  p_note         text default null,
  p_evidence_url text default null,
  p_request_id   text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_auth     jsonb := public.mandate_authorize(p_key_hash, 'phase.write', p_project_id);
  v_reason   text;
  v_from     public.project_phase;
  v_note     text := nullif(btrim(coalesce(p_note, '')), '');
  v_evidence text := nullif(btrim(coalesce(p_evidence_url, '')), '');
  v_prev_actor    text := current_setting('torrelume.phase_actor', true);
  v_prev_evidence text := current_setting('torrelume.phase_evidence_url', true);
  v_prev_mandate  text := current_setting('torrelume.phase_mandate_id', true);
begin
  if not (v_auth ->> 'ok')::boolean then
    v_reason := v_auth ->> 'reason';
  elsif p_phase is null then
    v_reason := 'invalid_phase';
  elsif v_note is not null and char_length(v_note) > 500 then
    v_reason := 'invalid_note';
  elsif v_evidence is not null
        and (v_evidence !~ '^https://[^\s<>"]+$' or char_length(v_evidence) not between 12 and 2048) then
    v_reason := 'invalid_evidence_url';
  elsif p_request_id is not null and char_length(p_request_id) not between 1 and 128 then
    v_reason := 'invalid_request_id';
  end if;

  if v_reason is not null then
    insert into public.audit_log (
      actor_kind, actor_key_prefix, actor_mandate_id, actor_agent_id, action, resource, project_id,
      outcome, reason, request_id, metadata
    ) values (
      'agent', v_auth ->> 'key_prefix', (v_auth ->> 'mandate_id')::uuid, (v_auth ->> 'agent_id')::uuid,
      'phase.set', 'project:' || coalesce(p_project_id::text, '?'), p_project_id,
      'refused', v_reason,
      case when p_request_id is not null and char_length(p_request_id) between 1 and 128
           then p_request_id end,
      jsonb_build_object('phase', p_phase)
    );
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  select p.phase into v_from from public.projects p where p.id = p_project_id for update;

  perform set_config('torrelume.phase_actor', left('agent:' || (v_auth ->> 'agent_slug'), 96), true);
  perform set_config('torrelume.phase_evidence_url', coalesce(v_evidence, ''), true);
  perform set_config('torrelume.phase_mandate_id', v_auth ->> 'mandate_id', true);

  update public.projects
     set phase = p_phase,
         phase_note = coalesce(v_note, phase_note)
   where id = p_project_id;

  perform set_config('torrelume.phase_actor', coalesce(v_prev_actor, ''), true);
  perform set_config('torrelume.phase_evidence_url', coalesce(v_prev_evidence, ''), true);
  perform set_config('torrelume.phase_mandate_id', coalesce(v_prev_mandate, ''), true);

  insert into public.audit_log (
    actor_kind, actor_key_prefix, actor_mandate_id, actor_agent_id, action, resource, project_id,
    outcome, request_id, metadata
  ) values (
    'agent', v_auth ->> 'key_prefix', (v_auth ->> 'mandate_id')::uuid, (v_auth ->> 'agent_id')::uuid,
    'phase.set', 'project:' || p_project_id, p_project_id, 'allowed', p_request_id,
    jsonb_build_object('from', v_from, 'to', p_phase, 'evidence_url', v_evidence,
                       'note_changed', v_note is not null)
  );

  return jsonb_build_object('ok', true, 'project_id', p_project_id, 'from', v_from, 'to', p_phase,
                            'changed', v_from is distinct from p_phase);
end;
$$;

comment on function public.agent_set_phase(text, uuid, public.project_phase, text, text, text) is
  'service_role only, for the MCP phase_set tool (ADR-0021 D6): the key''s mandate must be active, unexpired, hold phase.write and cover the project. Allowed → phase (+ note) set, history + audit rows; refused → audit row only, {ok:false, reason}.';

-- 7. mandate_spend -------------------------------------------------------------------------------------------
-- € on the api meter for one mandate since the start of the current day or month, at the ledger's
-- precision (8 decimals). Both are counted in one fixed time zone (Europe/Lisbon; 087 replaces it with
-- UTC, the clock of the gateway's budgets). The subscription meter never counts (D2b).
create or replace function public.mandate_spend(
  p_mandate_id uuid,
  p_period     text default 'month'
) returns numeric
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_since timestamptz;
  v_sum   numeric;
begin
  if p_mandate_id is null then
    raise exception 'mandate_spend: a mandate is required' using errcode = '22023';
  end if;
  if p_period is null or p_period not in ('day', 'month') then
    raise exception 'mandate_spend: period must be day or month, not %', p_period using errcode = '22023';
  end if;
  v_since := date_trunc(p_period, now(), 'Europe/Lisbon');

  select coalesce(sum(u.cost_eur), 0)::numeric(14, 8) into v_sum
    from public.usage_ledger u
   where u.mandate_id = p_mandate_id
     and u.meter = 'api'
     and u.occurred_at >= v_since;
  return v_sum;
end;
$$;

comment on function public.mandate_spend(uuid, text) is
  '€ spent on the api meter by one mandate since the start of the current day or month (in one fixed time zone; UTC from 087 on). service_role, torrelume_gateway and torrelume_sentinel.';

-- 8. expire_mandates -----------------------------------------------------------------------------------------
-- Keys stop working at expires_at regardless (mandate_authorize checks the time); this only makes the
-- status say so, for the Sentinel page and the "expiring" part of the morning briefing.
create or replace function public.expire_mandates()
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_prev  text := current_setting('torrelume.actor_kind', true);
  v_count integer;
begin
  perform set_config('torrelume.actor_kind', 'system', true);
  update public.mandates
     set status = 'expired'
   where status in ('active', 'paused')
     and expires_at <= now();
  get diagnostics v_count = row_count;
  perform set_config('torrelume.actor_kind', coalesce(v_prev, ''), true);
  return v_count;
end;
$$;

comment on function public.expire_mandates() is
  'Marks active/paused mandates past expires_at as expired (audited as system) and returns the count. service_role and the hourly pg_cron job torrelume-mandates-expire.';

-- 9. grants ---------------------------------------------------------------------------------------------------
revoke all on function public.mandate_authorize(text, public.mandate_capability, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.mint_mandate_key(uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.record_usage(public.usage_source, public.usage_meter, text, uuid, uuid, uuid, text, bigint, bigint, bigint, numeric, integer, public.usage_outcome, numeric, numeric, timestamptz, text, timestamptz)
  from public, anon, authenticated, service_role;
revoke all on function public.append_audit(public.audit_actor_kind, text, public.audit_outcome, text, uuid, uuid, text, uuid, text, text, inet, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.sentinel_pause_mandate(uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.sentinel_revoke_mandate(uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.agent_set_phase(text, uuid, public.project_phase, text, text, text)
  from public, anon, authenticated, service_role;
revoke all on function public.mandate_spend(uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.expire_mandates()
  from public, anon, authenticated, service_role;

grant execute on function public.mint_mandate_key(uuid, text) to authenticated;
grant execute on function public.record_usage(public.usage_source, public.usage_meter, text, uuid, uuid, uuid, text, bigint, bigint, bigint, numeric, integer, public.usage_outcome, numeric, numeric, timestamptz, text, timestamptz)
  to torrelume_gateway, torrelume_sentinel;
grant execute on function public.append_audit(public.audit_actor_kind, text, public.audit_outcome, text, uuid, uuid, text, uuid, text, text, inet, jsonb)
  to service_role;
grant execute on function public.sentinel_pause_mandate(uuid, text)  to torrelume_sentinel;
grant execute on function public.sentinel_revoke_mandate(uuid, text) to torrelume_sentinel;
grant execute on function public.agent_set_phase(text, uuid, public.project_phase, text, text, text)
  to service_role;
grant execute on function public.mandate_spend(uuid, text) to service_role, torrelume_gateway, torrelume_sentinel;
grant execute on function public.expire_mandates() to service_role;

-- 10. hourly expiry ------------------------------------------------------------------------------------------
-- Guarded like 000014: a bare database has no pg_cron. cron.schedule upserts by name.
do $cron$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('torrelume-mandates-expire', '7 * * * *', $job$select public.expire_mandates()$job$);
    raise notice 'mandates: scheduled torrelume-mandates-expire (7 * * * *)';
  else
    raise notice 'mandates: pg_cron not installed; schedule torrelume-mandates-expire by hand once it is';
  end if;
end $cron$;
