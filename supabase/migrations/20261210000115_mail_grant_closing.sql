-- ADR-0026 (amendment A3) · docs/01-DATA-MODEL.md §9.17
--
-- Atlas and mail: what the in-app decision, the Sentinel panel and the closing line need from the
-- database. The owner's decisions themselves use the functions of migration 102 unchanged
-- (mail_grant_decide / _open / _close, mail_account_set_atlas_access); this adds:
--
--   1. mail_grants.closing_notified_at: when the owner was sent the one Telegram line about a window that
--      closed or expired (D6). Expiry stays computed (expires_at <= now()), nothing sweeps statuses;
--      the line is sent by the app's cron route (POST /api/cron/mail-windows) through
--      mail_grant_closing_claim() below, at most once per window.
--   2. mail_grant_uses.repeats + the refusal fold: a refusal a key already had
--      in the last minute, for the same reason, is counted on that row instead of written again, in
--      mail_grant_uses and in audit_log. mail_grant_request folds its refusals the same way (audit_log
--      only, which is append-only: a repeat there is answered and not written). The first refusal is
--      always written, so the sentinel rule `mail.non_atlas_key` (reads audit_log) still sees it.
--      Signatures and answers of both functions are unchanged.
--   3. mail_grant_closing_claim(limit): service_role only. Marks the windows that ended (closed, or
--      open and past expires_at) and were not yet told, and returns their counts, account labels and
--      times. At most once: a Telegram failure loses the line (the window stays on Sentinel).
--      Windows ended over 24 h ago, and schedule windows (migration 116: a digest run is not news), are
--      marked without a line.
--
-- Idempotent: `add column if not exists`, guarded constraint, `create or replace`.

-- 1. columns ---------------------------------------------------------------------------------------------
alter table public.mail_grants add column if not exists closing_notified_at timestamptz;
alter table public.mail_grant_uses add column if not exists repeats integer not null default 0;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'mail_grant_uses_repeats_check'
                 and conrelid = 'public.mail_grant_uses'::regclass) then
    alter table public.mail_grant_uses
      add constraint mail_grant_uses_repeats_check check (repeats >= 0);
  end if;
end
$$;

comment on column public.mail_grants.closing_notified_at is
  '(ADR-0026 D6, A3) — when the closing line went to the owner (or the window was marked without one: over 24 h old, or a schedule window). Set only by mail_grant_closing_claim().';
comment on column public.mail_grant_uses.repeats is
  '(ADR-0026 A3) — further identical refusals (same key, same reason) within a minute of this row, counted here instead of written again. Always 0 on allowed rows.';

-- Windows that ended before this migration were never told about: mark them, so the first run of
-- the cron route does not send a backlog.
update public.mail_grants
   set closing_notified_at = now()
 where closing_notified_at is null and opened_at is not null
   and (status = 'closed' or (status = 'open' and expires_at <= now()));

create index if not exists mail_grants_closing_due_idx
  on public.mail_grants (expires_at)
  where closing_notified_at is null and opened_at is not null;

-- 2. mail_grant_request: same as migration 102, plus the refusal fold (A3) --------------------------------
create or replace function public.mail_grant_request(
  p_key_hash    text,
  p_account_ids uuid[],
  p_scope       public.mail_grant_scope,
  p_minutes     integer default 30,
  p_reason      text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_key     jsonb := public.mail_key_check(p_key_hash);
  v_reason  text := nullif(btrim(coalesce(p_reason, '')), '');
  v_ids     uuid[];
  v_refusal text;
  v_id      uuid;
  v_pending uuid;
begin
  select array_agg(distinct x order by x) into v_ids from unnest(p_account_ids) x where x is not null;

  if not (v_key ->> 'ok')::boolean then
    v_refusal := v_key ->> 'reason';
  elsif p_scope is null then
    v_refusal := 'invalid_scope';
  elsif p_minutes is null or p_minutes not between 1 and 120 then
    v_refusal := 'invalid_minutes';
  elsif v_reason is not null and char_length(v_reason) > 500 then
    v_refusal := 'invalid_reason';
  elsif v_ids is null or cardinality(v_ids) > 10 then
    v_refusal := 'invalid_accounts';
  elsif exists (select 1 from unnest(v_ids) x
                 where not exists (select 1 from public.mail_agent_accounts m where m.account_id = x)) then
    v_refusal := 'account_not_allowed';
  end if;

  if v_refusal is null then
    -- A request nobody answered in 15 minutes lapses, so it does not block this one.
    update public.mail_grants
       set status = 'refused', closed_at = now(), closed_reason = 'pending_expired'
     where api_key_id = (v_key ->> 'key_id')::uuid and status = 'pending' and pending_until <= now();

    select id into v_pending from public.mail_grants
     where api_key_id = (v_key ->> 'key_id')::uuid and status = 'pending';
    if found then
      v_refusal := 'pending_exists';
    end if;
  end if;

  if v_refusal is not null then
    -- A3: the same refusal for the same key within a minute is answered but not written again, so
    -- no key can fill audit_log by asking in a loop. The first one stays, for the sentinel to read.
    if exists (select 1 from public.audit_log l
                where l.occurred_at > now() - interval '1 minute'
                  and l.action = 'mail.grant_request' and l.outcome = 'refused' and l.reason = v_refusal
                  and l.actor_key_prefix is not distinct from (v_key ->> 'key_prefix')) then
      return jsonb_build_object('ok', false, 'reason', v_refusal, 'grant_id', v_pending);
    end if;
    insert into public.audit_log (actor_kind, actor_key_prefix, actor_agent_id, action, resource, outcome,
                                  reason, metadata)
    values ('agent', v_key ->> 'key_prefix', (v_key ->> 'agent_id')::uuid, 'mail.grant_request', 'mail_grants',
            'refused', v_refusal,
            jsonb_build_object('scope', p_scope, 'minutes', p_minutes, 'account_ids', to_jsonb(v_ids),
                               'pending_id', v_pending));
    return jsonb_build_object('ok', false, 'reason', v_refusal, 'grant_id', v_pending);
  end if;

  insert into public.mail_grants (api_key_id, account_ids, scope, minutes, reason, opened_by)
  values ((v_key ->> 'key_id')::uuid, v_ids, p_scope, p_minutes, v_reason, 'atlas')
  returning id into v_id;

  insert into public.audit_log (actor_kind, actor_key_prefix, actor_agent_id, action, resource, outcome, metadata)
  values ('agent', v_key ->> 'key_prefix', (v_key ->> 'agent_id')::uuid, 'mail.grant_request',
          'mail_grant:' || v_id, 'allowed',
          jsonb_build_object('scope', p_scope, 'minutes', p_minutes, 'account_ids', to_jsonb(v_ids)));

  return jsonb_build_object('ok', true, 'grant_id', v_id, 'status', 'pending',
                            'pending_until', (select pending_until from public.mail_grants where id = v_id));
end;
$$;

comment on function public.mail_grant_request(text, uuid[], public.mail_grant_scope, integer, text) is
  '(ADR-0026 D2) — service_role (the Agent API, with the caller''s key hash): records a pending request for a window. Refused unless the key is Atlas''s live mail key, every account is allowed for Atlas, minutes 1–120, and no other request is waiting (one lapses after 15 min). Audited either way; since migration 115 (A3) a refusal identical to one of the last minute (same key prefix, same reason) is answered without a second audit row. Never opens a window.';

-- 3. mail_grant_use: same as migration 102, plus the refusal fold (A3) ------------------------------------
create or replace function public.mail_grant_use(
  p_key_hash   text,
  p_account_id uuid,
  p_action     text,
  p_messages   integer,
  p_folder     text default null,
  p_uids       bigint[] default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_key     jsonb := public.mail_key_check(p_key_hash);
  v_key_id  uuid := (v_key ->> 'key_id')::uuid;
  v_refusal text;
  v_grant   public.mail_grants%rowtype;
begin
  if p_action is null or p_action not in ('list', 'body', 'draft') then
    v_refusal := 'invalid_action';
  elsif p_messages is null or p_messages not between 0 and 50
        or (p_uids is not null and cardinality(p_uids) > 50)
        or (p_folder is not null and char_length(p_folder) not between 1 and 200) then
    v_refusal := 'invalid_request';
  elsif not (v_key ->> 'ok')::boolean then
    v_refusal := v_key ->> 'reason';
  elsif p_action = 'draft' and not (v_key ->> 'can_draft')::boolean then
    v_refusal := 'no_draft_scope';
  elsif not exists (select 1 from public.mail_agent_accounts m where m.account_id = p_account_id) then
    v_refusal := 'account_not_allowed';
  elsif (select count(*) from public.mail_grant_uses u
          where u.api_key_id = v_key_id and u.at > now() - interval '1 minute') >= 10 then
    v_refusal := 'rate_limited';
  end if;

  if v_refusal is null then
    -- The window that covers this account and action; the longest-lived one if several. Counters
    -- move in the same statement as their limit check, so two calls cannot both pass at 19 of 20.
    update public.mail_grants g
       set headers_listed = g.headers_listed + case when p_action = 'list' then p_messages else 0 end,
           bodies_read    = g.bodies_read    + case when p_action = 'body' then p_messages else 0 end,
           drafts_saved   = g.drafts_saved   + case when p_action = 'draft' then p_messages else 0 end
     where g.id = (
             select c.id from public.mail_grants c
              where c.api_key_id = v_key_id and c.status = 'open' and c.expires_at > now()
                and p_account_id = any (c.account_ids)
                and (p_action = 'list' or c.scope = 'content')
                and (p_action <> 'draft' or c.decided_via <> 'schedule')
                and (p_action <> 'body' or c.bodies_read + p_messages <= 20)
                and (p_action <> 'draft' or c.drafts_saved + p_messages <= 10)
              order by c.expires_at desc
              limit 1
              for update)
       -- Re-checked on the locked row: a concurrent call that waited for the lock sees the counts
       -- the first one wrote (the sub-select is not re-run).
       and g.status = 'open' and g.expires_at > now()
       and (p_action <> 'body' or g.bodies_read + p_messages <= 20)
       and (p_action <> 'draft' or g.drafts_saved + p_messages <= 10)
    returning g.* into v_grant;

    if not found then
      v_refusal := case
        when not exists (select 1 from public.mail_grants c
                          where c.api_key_id = v_key_id and c.status = 'open' and c.expires_at > now()
                            and p_account_id = any (c.account_ids)) then 'no_open_window'
        when p_action in ('body', 'draft')
             and not exists (select 1 from public.mail_grants c
                              where c.api_key_id = v_key_id and c.status = 'open' and c.expires_at > now()
                                and p_account_id = any (c.account_ids) and c.scope = 'content') then 'scope_headers_only'
        else 'window_limit_reached' end;
    end if;
  end if;

  -- A3: a refusal this key already had in the last minute, for the same reason, is counted on that
  -- row (`repeats`) instead of being written again, here and in audit_log. A key calling in a loop
  -- leaves one row per reason per minute; the first one is always written, so the sentinel sees it.
  -- Allowed calls are never folded, and the 10-a-minute limit above still counts rows.
  if v_refusal is not null then
    update public.mail_grant_uses u
       set repeats = u.repeats + 1
     where u.id = (select r.id from public.mail_grant_uses r
                    where r.at > now() - interval '1 minute'
                      and r.api_key_id is not distinct from v_key_id
                      and r.outcome = 'refused' and r.reason = v_refusal
                    order by r.at desc, r.id desc
                    limit 1);
    if found then
      return jsonb_build_object('ok', false, 'reason', v_refusal);
    end if;
  end if;

  insert into public.mail_grant_uses (grant_id, api_key_id, account_id, action, folder, uids, messages,
                                      outcome, reason)
  values (v_grant.id, v_key_id, p_account_id,
          case when p_action in ('list', 'body', 'draft') then p_action else 'list' end,
          case when p_folder is not null and char_length(p_folder) between 1 and 200 then p_folder end,
          case when p_uids is not null and cardinality(p_uids) <= 50 then p_uids end,
          case when p_messages between 0 and 50 then p_messages else 0 end,
          case when v_refusal is null then 'allowed' else 'refused' end::public.audit_outcome,
          v_refusal);

  insert into public.audit_log (actor_kind, actor_key_prefix, actor_agent_id, action, resource, outcome,
                                reason, metadata)
  values ('agent', v_key ->> 'key_prefix', (v_key ->> 'agent_id')::uuid, 'mail.' || coalesce(
            case when p_action in ('list', 'body', 'draft') then p_action end, 'invalid'),
          'mail_account:' || coalesce(p_account_id::text, 'none'),
          case when v_refusal is null then 'allowed' else 'refused' end::public.audit_outcome, v_refusal,
          jsonb_build_object('grant_id', v_grant.id, 'messages', p_messages,
                             'folder', left(p_folder, 200),
                             'uids', case when p_uids is not null and cardinality(p_uids) <= 50
                                          then to_jsonb(p_uids) end));

  if v_refusal is not null then
    return jsonb_build_object('ok', false, 'reason', v_refusal);
  end if;
  return jsonb_build_object('ok', true, 'grant_id', v_grant.id, 'scope', v_grant.scope,
                            'expires_at', v_grant.expires_at,
                            'bodies_left', 20 - v_grant.bodies_read, 'drafts_left', 10 - v_grant.drafts_saved);
end;
$$;

comment on function public.mail_grant_use(text, uuid, text, integer, text, bigint[]) is
  '(ADR-0026 D2–D6, D9) — service_role (the Agent API, before each IMAP call, with the caller''s key hash): allowed only for Atlas''s live mail key, an account allowed for Atlas, under 10 calls a minute, inside an open unexpired window on that account whose scope covers the action (list: any; body, draft: content; draft also needs mail:draft and a window the owner opened, not a schedule), with 20 bodies / 10 drafts per window at most, counted in messages. Writes one mail_grant_uses row and one audit_log row either way (UIDs, never content); since migration 115 (A3) a refusal identical to one of the last minute (same key, same reason) adds 1 to that row''s repeats instead.';

-- 4. the closing line: claim the windows that ended -------------------------------------------------------
create or replace function public.mail_grant_closing_claim(p_limit integer default 20)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_out jsonb;
begin
  with due as (
    select g.id
      from public.mail_grants g
     where g.closing_notified_at is null
       and g.opened_at is not null
       and (g.status = 'closed' or (g.status = 'open' and g.expires_at <= now()))
     order by g.expires_at, g.id
     limit greatest(1, least(coalesce(p_limit, 20), 100))
     for update skip locked
  ), marked as (
    update public.mail_grants g
       set closing_notified_at = now()
      from due
     where g.id = due.id
    returning g.*
  ), shaped as (
    select m.*,
           -- Closed after it had already expired (by a late "Close" or "Stop everything"): it expired.
           case when m.status = 'closed' and m.closed_at < m.expires_at then m.closed_at
                else m.expires_at end as ended_at,
           case when m.status = 'closed' and m.closed_at < m.expires_at then m.closed_reason
                else 'expired' end as ended_how
      from marked m
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'grant_id', s.id,
           'scope', s.scope,
           'opened_by', s.opened_by,
           'opened_at', s.opened_at,
           'ended_at', s.ended_at,
           'ended_how', s.ended_how,
           'headers_listed', s.headers_listed,
           'bodies_read', s.bodies_read,
           'drafts_saved', s.drafts_saved,
           -- The owner's own names for their accounts (never the address); a removed account has none.
           'account_labels', (select coalesce(jsonb_agg(a.label order by a.sort_order, a.label), '[]'::jsonb)
                                from public.mail_accounts a where a.id = any (s.account_ids)),
           'accounts', cardinality(s.account_ids),
           'send', s.decided_via is distinct from 'schedule' and s.ended_at > now() - interval '24 hours')
         order by s.ended_at), '[]'::jsonb)
    into v_out
    from shaped s;
  return v_out;
end;
$$;

comment on function public.mail_grant_closing_claim(integer) is
  '(ADR-0026 D6, A3) — service_role (POST /api/cron/mail-windows, and the app right after the owner closes a window): marks up to p_limit (1–100) windows that ended (closed, or open past expires_at) and were not yet told, and returns [{grant_id, scope, opened_by, opened_at, ended_at, ended_how (expired | owner | key_suspended | key_revoked), headers_listed, bodies_read, drafts_saved, account_labels, accounts, send}]. At most once per window; send = false for a schedule window or one that ended over 24 h ago. Counts and labels only.';

revoke all on function public.mail_grant_closing_claim(integer) from public, anon, authenticated, service_role;
grant execute on function public.mail_grant_closing_claim(integer) to service_role;

-- 102's grants still hold (create or replace keeps them); restated so this file alone is the truth.
revoke all on function public.mail_grant_request(text, uuid[], public.mail_grant_scope, integer, text)
  from public, anon, authenticated, service_role;
revoke all on function public.mail_grant_use(text, uuid, text, integer, text, bigint[])
  from public, anon, authenticated, service_role;
grant execute on function public.mail_grant_request(text, uuid[], public.mail_grant_scope, integer, text) to service_role;
grant execute on function public.mail_grant_use(text, uuid, text, integer, text, bigint[]) to service_role;
