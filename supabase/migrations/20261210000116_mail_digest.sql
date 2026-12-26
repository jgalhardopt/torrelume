-- ADR-0026 D3 (amendment A4) · docs/01-DATA-MODEL.md §9.23
--
-- Atlas and mail: the scheduled digest. The owner sets it in Settings → Mail → Scheduled digest (stored
-- in app_settings, key `mail_digest`). A scheduler outside the app (docs/dev/cron-routes.md) calls
-- POST /api/cron/mail-digest; when a time the owner chose is due, the app opens a window **for that run
-- only**, reads the headers itself, records every read against that window, closes it and keeps the digest
-- for Atlas's briefing.
--
-- Why the functions of migration 102 were not enough (A4):
--   * mail_grant_open() is the owner's (is_admin()); a timer has no session. mail_digest_begin() opens a
--     run window from service_role, and only on Atlas's live mail key and accounts the owner allowed for
--     Atlas, so "Stop everything" (the key suspended) and taking an account away both stop the digest.
--   * mail_grant_use() takes the caller's key hash and picks any open window. The digest is read by
--     torrelume, not by Atlas: mail_digest_use() records each read against the run's own window by id,
--     `list` only, with no key (api_key_id null), so it never counts towards Atlas's 10 calls a minute.
--   * A run window sits on Atlas's key (mail_grants.api_key_id is not null), so under migrations 102
--     and 115 a `list` from Atlas's key would have matched it while a run was open. mail_grant_use()
--     is restated below from migration 115 (its refusal fold kept) with schedule windows
--     left out for every action (lines marked `116:`), so the digest hands Atlas the digest, never
--     mailbox access (D3).
--
-- Order: this file must run after 20261210000115_mail_grant_closing.sql, which restates the same
-- function; 116 sorts after it, so this copy is the one that stays. A later migration that restates
-- mail_grant_use again must keep the `116:` lines.
--
-- Headers only, whatever the settings say: a run window is `headers` (a check below), the use
-- function only knows `list`, and mail_digests refuses a digest with a body-like key.
--
-- Idempotent: `if not exists`, guarded constraints, `create or replace`.

-- 1. mail_grants: a run window ends as `run_ended`, and is never `content` ------------------------------------
alter table public.mail_grants drop constraint if exists mail_grants_closed_reason_check;
alter table public.mail_grants add constraint mail_grants_closed_reason_check check (
  closed_reason is null or closed_reason in
    ('owner', 'key_suspended', 'key_revoked', 'refused', 'pending_expired', 'run_ended'));

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'mail_grants_schedule_headers'
                 and conrelid = 'public.mail_grants'::regclass) then
    alter table public.mail_grants
      add constraint mail_grants_schedule_headers
      check (decided_via is distinct from 'schedule' or scope = 'headers');
  end if;
end
$$;

-- 2. the runs and their digests -------------------------------------------------------------------------------
create table if not exists public.mail_digests (
  id          uuid primary key default gen_random_uuid(),
  -- The scheduled time (local wall clock, stored as the instant) this run is for. Unique:
  -- two timers, two app processes or a restart cannot run the same time twice.
  slot_at     timestamptz not null,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  -- The run's own window; null when the run was refused before one opened.
  grant_id    uuid references public.mail_grants (id) on delete restrict,
  status      text not null default 'running'
                check (status in ('running', 'ok', 'partial', 'failed', 'refused')),
  reason      text check (reason is null or reason ~ '^[a-z_]{1,40}$'),
  -- Counts per account, top senders and the newest few (account, sender, subject, date). Never
  -- text: a body-like key is refused here as a last line (the app builds it from a whitelist).
  digest      jsonb check (digest is null or (jsonb_typeof(digest) = 'object'
                                              and octet_length(digest::text) <= 65536)),
  constraint mail_digests_slot_unique unique (slot_at),
  constraint mail_digests_state check ((status = 'running') = (finished_at is null)),
  constraint mail_digests_refused_no_window check (status <> 'refused' or grant_id is null),
  constraint mail_digests_no_body check (
    digest is null
    or not (digest::text ~ '"(body|text|text_fenced|html|snippet|excerpt|content|source)"\s*:'))
);

create index if not exists mail_digests_recent_idx on public.mail_digests (started_at desc);

comment on table public.mail_digests is
  '(ADR-0026 D3, A4) — one row per scheduled digest run: the slot it ran for, its window (mail_grants, decided_via schedule), status and the digest (counts, senders, subjects, dates; never text). Written only by mail_digest_begin/_use/_finish (service_role); the owner reads it (RLS); kept 30 days.';

alter table public.mail_digests enable row level security;
revoke all on public.mail_digests from public, anon, authenticated, service_role;
grant select on public.mail_digests to authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'mail_digests'
                 and policyname = 'admin_read') then
    create policy admin_read on public.mail_digests for select to authenticated
      using ((select public.is_admin()));
  end if;
end
$$;

-- 3. a run begins: re-checks the key and the accounts, opens the run window ----------------------------------------
create or replace function public.mail_digest_begin(p_slot_at timestamptz, p_account_ids uuid[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_ids     uuid[];
  v_key     uuid;
  v_refusal text;
  v_run     uuid;
  v_grant   uuid;
  v_expires timestamptz := now() + interval '10 minutes';
begin
  -- A slot more than a minute ahead or a day old is a caller bug, not a run.
  if p_slot_at is null or p_slot_at > now() + interval '1 minute' or p_slot_at < now() - interval '1 day' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_slot');
  end if;
  if exists (select 1 from public.mail_digests where slot_at = p_slot_at) then
    return jsonb_build_object('ok', false, 'reason', 'already_run');
  end if;

  -- Housekeeping: subjects are kept 30 days; a run that died mid-way is marked (its window closes by
  -- expiry, computed, nothing to sweep).
  delete from public.mail_digests where started_at < now() - interval '30 days';
  update public.mail_digests
     set status = 'failed', reason = 'interrupted', finished_at = now()
   where status = 'running' and started_at < now() - interval '15 minutes';

  select array_agg(distinct x order by x) into v_ids from unnest(p_account_ids) x where x is not null;
  if v_ids is null or cardinality(v_ids) > 10 then
    v_refusal := 'invalid_accounts';
  elsif exists (select 1 from unnest(v_ids) x
                 where not exists (select 1 from public.mail_agent_accounts m where m.account_id = x)) then
    v_refusal := 'account_not_allowed';
  else
    -- Atlas's live mail key, as mail_grant_open() finds it. Suspended ("Stop everything")
    -- or revoked = no digest.
    select k.id into v_key
      from public.api_keys k join public.agents a on a.id = k.agent_id
     where 'mail:read' = any (k.scopes) and k.revoked_at is null and k.suspended_at is null
       and k.mandate_id is null and a.slug = 'atlas' and a.active;
    if not found then
      v_refusal := 'no_mail_key';
    end if;
  end if;

  if v_refusal is not null then
    insert into public.mail_digests (slot_at, status, reason, finished_at)
    values (p_slot_at, 'refused', v_refusal, now())
    on conflict (slot_at) do nothing
    returning id into v_run;
    if v_run is null then
      return jsonb_build_object('ok', false, 'reason', 'already_run');
    end if;
    insert into public.audit_log (actor_kind, action, resource, outcome, reason, metadata)
    values ('system', 'mail.digest_run', 'mail_digest:' || v_run, 'refused', v_refusal,
            jsonb_build_object('slot_at', p_slot_at, 'accounts', coalesce(cardinality(v_ids), 0)));
    return jsonb_build_object('ok', false, 'reason', v_refusal, 'run_id', v_run);
  end if;

  insert into public.mail_digests (slot_at) values (p_slot_at)
  on conflict (slot_at) do nothing
  returning id into v_run;
  if v_run is null then
    return jsonb_build_object('ok', false, 'reason', 'already_run');
  end if;

  -- The schedule is the owner's (set in Settings): opened_by owner; decided_via schedule marks the run
  -- window (115's closing line skips it). Headers, 10 minutes as a backstop; the run closes it.
  insert into public.mail_grants (api_key_id, account_ids, scope, minutes, reason, opened_by, status,
                                  decided_via, decided_at, opened_at, expires_at)
  values (v_key, v_ids, 'headers', 10, 'Resumo agendado', 'owner', 'open', 'schedule', now(), now(), v_expires)
  returning id into v_grant;

  update public.mail_digests set grant_id = v_grant where id = v_run;

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('system', 'mail.digest_run', 'mail_digest:' || v_run, 'allowed',
          jsonb_build_object('slot_at', p_slot_at, 'grant_id', v_grant, 'accounts', cardinality(v_ids)));

  return jsonb_build_object('ok', true, 'run_id', v_run, 'grant_id', v_grant, 'expires_at', v_expires);
end;
$$;

comment on function public.mail_digest_begin(timestamptz, uuid[]) is
  '(ADR-0026 D3, A4) — service_role (POST /api/cron/mail-digest): starts the run for one scheduled slot, once (unique slot). Refused (and recorded) unless every account is allowed for Atlas and Atlas''s mail key is live; otherwise opens a headers-only window for this run (decided_via schedule, 10 min backstop). Also deletes runs over 30 days old and marks runs stuck over 15 min as failed. Audited (mail.digest_run).';

-- 4. each read of a run, recorded against the run's own window ----------------------------------------------------
create or replace function public.mail_digest_use(
  p_run_id     uuid,
  p_account_id uuid,
  p_folder     text,
  p_uids       bigint[]
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r         public.mail_digests%rowtype;
  g         public.mail_grants%rowtype;
  v_n       integer := coalesce(cardinality(p_uids), 0);
  v_refusal text;
begin
  select * into r from public.mail_digests where id = p_run_id;
  if not found or r.status <> 'running' or r.grant_id is null then
    v_refusal := 'no_run';
  elsif p_folder is null or char_length(p_folder) not between 1 and 200 or v_n > 50 then
    v_refusal := 'invalid_request';
  elsif not exists (select 1 from public.mail_agent_accounts m where m.account_id = p_account_id) then
    v_refusal := 'account_not_allowed';
  else
    update public.mail_grants c
       set headers_listed = c.headers_listed + v_n
     where c.id = r.grant_id and c.decided_via = 'schedule' and c.scope = 'headers'
       and c.status = 'open' and c.expires_at > now() and p_account_id = any (c.account_ids)
    returning c.* into g;
    if not found then
      v_refusal := 'no_open_window';
    end if;
  end if;

  insert into public.mail_grant_uses (grant_id, api_key_id, account_id, action, folder, uids, messages,
                                      outcome, reason)
  values (r.grant_id, null, p_account_id, 'list',
          case when p_folder is not null and char_length(p_folder) between 1 and 200 then p_folder end,
          case when v_n between 1 and 50 then p_uids end,
          case when v_n <= 50 then v_n else 0 end,
          case when v_refusal is null then 'allowed' else 'refused' end::public.audit_outcome,
          v_refusal);

  insert into public.audit_log (actor_kind, action, resource, outcome, reason, metadata)
  values ('system', 'mail.digest_list', 'mail_account:' || coalesce(p_account_id::text, 'none'),
          case when v_refusal is null then 'allowed' else 'refused' end::public.audit_outcome, v_refusal,
          jsonb_build_object('run_id', p_run_id, 'grant_id', r.grant_id, 'messages', v_n,
                             'folder', left(p_folder, 200),
                             'uids', case when v_n between 1 and 50 then to_jsonb(p_uids) end));

  if v_refusal is not null then
    return jsonb_build_object('ok', false, 'reason', v_refusal);
  end if;
  return jsonb_build_object('ok', true, 'grant_id', g.id);
end;
$$;

comment on function public.mail_digest_use(uuid, uuid, text, bigint[]) is
  '(ADR-0026 D3, D6, A4) — service_role: records one header listing of a digest run (folder, UIDs, ≤ 50) against the run''s own open window (decided_via schedule, headers), on an account still allowed for Atlas. `list` only: there is no body action. One mail_grant_uses row (api_key_id null: the digest is torrelume reading, not Atlas''s key) and one audit_log row (mail.digest_list), allowed or refused. The caller drops what it read when refused.';

-- 5. a run ends: the window closes, the digest is kept -----------------------------------------------------------
create or replace function public.mail_digest_finish(
  p_run_id uuid,
  p_status text,
  p_reason text default null,
  p_digest jsonb default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  r public.mail_digests%rowtype;
begin
  select * into r from public.mail_digests where id = p_run_id for update;
  if not found or r.status <> 'running' then
    return jsonb_build_object('ok', false, 'reason', 'no_run');
  end if;
  if p_status is null or p_status not in ('ok', 'partial', 'failed') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_status');
  end if;
  if p_reason is not null and p_reason !~ '^[a-z_]{1,40}$' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_reason');
  end if;
  if p_digest is not null and (jsonb_typeof(p_digest) <> 'object' or octet_length(p_digest::text) > 65536
       or p_digest::text ~ '"(body|text|text_fenced|html|snippet|excerpt|content|source)"\s*:') then
    -- The window still closes: a refused digest must not leave it open.
    update public.mail_grants
       set status = 'closed', closed_at = now(), closed_reason = 'run_ended'
     where id = r.grant_id and status = 'open';
    update public.mail_digests
       set status = 'failed', reason = 'invalid_digest', finished_at = now()
     where id = r.id;
    return jsonb_build_object('ok', false, 'reason', 'invalid_digest');
  end if;

  update public.mail_grants
     set status = 'closed', closed_at = now(), closed_reason = 'run_ended'
   where id = r.grant_id and status = 'open';

  update public.mail_digests
     set status = p_status, reason = p_reason, digest = p_digest, finished_at = now()
   where id = r.id;

  insert into public.audit_log (actor_kind, action, resource, outcome, reason, metadata)
  values ('system', 'mail.digest_finish', 'mail_digest:' || r.id,
          case when p_status = 'failed' then 'refused' else 'allowed' end::public.audit_outcome,
          case when p_status = 'failed' then coalesce(p_reason, 'failed') end,
          jsonb_build_object('status', p_status, 'grant_id', r.grant_id,
                             'messages', case when jsonb_typeof(p_digest -> 'total') = 'number'
                                              then p_digest -> 'total' end));

  return jsonb_build_object('ok', true, 'run_id', r.id, 'status', p_status);
end;
$$;

comment on function public.mail_digest_finish(uuid, text, text, jsonb) is
  '(ADR-0026 D3, A4) — service_role: ends a running digest run (ok | partial | failed), closes its window (closed_reason run_ended) and stores the digest (an object ≤ 64 KB with no body-like key; otherwise the run fails as invalid_digest, window closed all the same). Audited (mail.digest_finish, counts only).';

-- 6. mail_grant_use: as in migration 115 (with its refusal fold), schedule windows left out (A4) ----------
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
                and c.decided_via <> 'schedule'  -- 116: a digest run's window is torrelume's, never Atlas's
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
                            and c.decided_via <> 'schedule'  -- 116
                            and p_account_id = any (c.account_ids)) then 'no_open_window'
        when p_action in ('body', 'draft')
             and not exists (select 1 from public.mail_grants c
                              where c.api_key_id = v_key_id and c.status = 'open' and c.expires_at > now()
                                and c.decided_via <> 'schedule'  -- 116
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
  '(ADR-0026 D2–D6, D9) — service_role (the Agent API, before each IMAP call, with the caller''s key hash): allowed only for Atlas''s live mail key, an account allowed for Atlas, under 10 calls a minute, inside an open unexpired window on that account whose scope covers the action (list: any; body, draft: content; draft also needs mail:draft), with 20 bodies / 10 drafts per window at most, counted in messages. Since migration 116 (A4) a digest run''s window (decided_via schedule) never covers any action of Atlas''s key. Writes one mail_grant_uses row and one audit_log row either way (UIDs, never content); since migration 115 (A3) a refusal identical to one of the last minute (same key, same reason) adds 1 to that row''s repeats instead.';

-- 7. grants ------------------------------------------------------------------------------------------------------
revoke all on function public.mail_digest_begin(timestamptz, uuid[]) from public, anon, authenticated, service_role;
revoke all on function public.mail_digest_use(uuid, uuid, text, bigint[]) from public, anon, authenticated, service_role;
revoke all on function public.mail_digest_finish(uuid, text, text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.mail_grant_use(text, uuid, text, integer, text, bigint[])
  from public, anon, authenticated, service_role;
grant execute on function public.mail_digest_begin(timestamptz, uuid[]) to service_role;
grant execute on function public.mail_digest_use(uuid, uuid, text, bigint[]) to service_role;
grant execute on function public.mail_digest_finish(uuid, text, text, jsonb) to service_role;
grant execute on function public.mail_grant_use(text, uuid, text, integer, text, bigint[]) to service_role;
