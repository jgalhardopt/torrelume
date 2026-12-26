-- ADR-0026 (amendment A1) · docs/01-DATA-MODEL.md §9.17
--
-- Atlas and mail: the windows in which Atlas may read the owner's mail, and the only key that can ever
-- use one. Nothing here reads mail: the Agent API routes call mail_grant_use() before every IMAP call
-- and do the reading themselves.
--
-- Amendment A1: Atlas calls the Agent API with a **global** key (`atlas`), not a mandate, and the
-- Agent API refuses mandate keys. So mail access rides on that key, not on mandate capabilities:
--   * two Agent API scopes, `mail:read` and `mail:draft` (text values in api_keys.scopes; the app
--     ignores a scope it does not know, so an older app is not locked out by them);
--   * no `mandate_capability` value is added: a mandate can never hold mail access;
--   * a mail scope is allowed only on a live global key whose agent is `atlas` (trigger below), at
--     most one live key holds `mail:read` (unique index), and every call re-checks all of it.
--
--   who                     mail_agent_accounts   mail_grants / mail_grant_uses   functions
--   anon                    nothing               nothing                         nothing
--   authenticated, admin    read (RLS)            read (RLS)                      mail_account_set_atlas_access,
--                                                                                 mail_grant_open/_decide/_close
--   authenticated, other    nothing (RLS)         nothing (RLS)                   refused inside (is_admin)
--   service_role            read                  read                            mail_grant_request, mail_grant_use
--
-- No API role writes these tables directly: every change goes through a definer function that
-- checks who is calling and writes an audit_log row. Who decides a window: the owner's session only
-- (is_admin()). The Agent API runs as service_role, so it can ask (mail_grant_request) and use
-- (mail_grant_use) but never decide; Atlas cannot open its own window.
--
-- A window closes when it expires (computed: expires_at <= now(), nothing to sweep), when the owner
-- closes it, or when its key is suspended ("Stop everything") or revoked: a trigger on api_keys closes
-- the key's windows in the same transaction. global_keys_resume() never reopens one.
--
-- Later migrations add the closing line (115), the scheduled digest (116) and the one-tap decision in
-- Telegram (118). `telegram_torrelume` and `schedule` exist in mail_grant_decided_via already, so 116
-- and 118 add no value to it.
--
-- Idempotent: guarded types, `if not exists`, `create or replace`, guarded triggers and policies.

-- 0. types ---------------------------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'mail_grant_scope') then
    create type public.mail_grant_scope as enum ('headers', 'content');
  end if;
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'mail_grant_status') then
    create type public.mail_grant_status as enum ('pending', 'open', 'refused', 'closed');
  end if;
  if not exists (select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
                 where n.nspname = 'public' and t.typname = 'mail_grant_decided_via') then
    create type public.mail_grant_decided_via as enum ('web', 'telegram_torrelume', 'schedule');
  end if;
end
$$;

-- 1. which accounts Atlas may ever be given ------------------------------------------------------------
-- A new account is not readable by default (ADR-0026 D1). A separate table, not a column on
-- mail_accounts: service_role holds the default table grants there and could flip a column.
create table if not exists public.mail_agent_accounts (
  account_id uuid primary key references public.mail_accounts (id) on delete cascade,
  allowed_at timestamptz not null default now(),
  allowed_by uuid
);

comment on table public.mail_agent_accounts is
  '(ADR-0026 D1) — the mail accounts Atlas may be given a window on. Written only by mail_account_set_atlas_access() (the owner, audited); deleting the account removes the row.';

-- 2. the windows ---------------------------------------------------------------------------------------
create table if not exists public.mail_grants (
  id             uuid primary key default gen_random_uuid(),
  -- The key the window is for: Atlas's global key. No cascade: a key is revoked, never deleted.
  api_key_id     uuid not null references public.api_keys (id) on delete restrict,
  account_ids    uuid[] not null
    check (cardinality(account_ids) between 1 and 10 and array_position(account_ids, null) is null),
  scope          public.mail_grant_scope not null,
  -- Length asked for (pending) or granted (open). 2 hours at most.
  minutes        integer not null check (minutes between 1 and 120),
  -- Atlas's reason: untrusted text, shown quoted.
  reason         text check (reason is null or char_length(reason) between 1 and 500),
  status         public.mail_grant_status not null default 'pending',
  -- `atlas`: Atlas asked (D2.1). `owner`: the owner opened it first (D2.4).
  opened_by      text not null check (opened_by in ('atlas', 'owner')),
  requested_at   timestamptz not null default now(),
  -- A request nobody answers lapses after 15 minutes.
  pending_until  timestamptz not null default now() + interval '15 minutes',
  decided_via    public.mail_grant_decided_via,
  decided_at     timestamptz,
  opened_at      timestamptz,
  expires_at     timestamptz,
  closed_at      timestamptz,
  closed_reason  text check (closed_reason is null or closed_reason in
                   ('owner', 'key_suspended', 'key_revoked', 'refused', 'pending_expired')),
  -- Counted in messages, not calls (D5): 20 bodies and 10 drafts per window at most.
  headers_listed integer not null default 0 check (headers_listed >= 0),
  bodies_read    integer not null default 0 check (bodies_read between 0 and 20),
  drafts_saved   integer not null default 0 check (drafts_saved between 0 and 10),
  constraint mail_grants_pending_window check (pending_until <= requested_at + interval '15 minutes'),
  constraint mail_grants_two_hours check (
    expires_at is null or (opened_at is not null and expires_at > opened_at
                           and expires_at <= opened_at + interval '2 hours')),
  constraint mail_grants_state check (
    case status
      when 'pending' then decided_at is null and opened_at is null and expires_at is null
                          and closed_at is null and closed_reason is null
      when 'open'    then decided_via is not null and decided_at is not null and opened_at is not null
                          and expires_at is not null and closed_at is null and closed_reason is null
      when 'refused' then opened_at is null and expires_at is null and closed_at is not null
                          and closed_reason is not null
      when 'closed'  then opened_at is not null and expires_at is not null and closed_at is not null
                          and closed_reason is not null
    end)
);

-- One request waiting per key: Atlas cannot queue a stack of them for the owner to tap through.
create unique index if not exists mail_grants_one_pending
  on public.mail_grants (api_key_id) where status = 'pending';
create index if not exists mail_grants_open_idx
  on public.mail_grants (api_key_id, expires_at) where status = 'open';
create index if not exists mail_grants_recent_idx on public.mail_grants (requested_at desc);

comment on table public.mail_grants is
  '(ADR-0026 D2) — time-boxed windows in which Atlas''s key may read the listed accounts. pending → open (the owner decides: web, or telegram_torrelume since migration 118) or refused; open → closed (the owner, key suspended/revoked). Expiry is computed (expires_at <= now()). Written only by the mail_grant_* functions.';

-- 3. every use of a window, allowed or refused ------------------------------------------------------------
create table if not exists public.mail_grant_uses (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  grant_id    uuid references public.mail_grants (id) on delete restrict,
  api_key_id  uuid,
  account_id  uuid,
  action      text not null check (action in ('list', 'body', 'draft')),
  folder      text check (folder is null or char_length(folder) between 1 and 200),
  -- IMAP UIDs touched (list: those returned; body: those read; draft: the In-Reply-To UID).
  uids        bigint[] check (uids is null or cardinality(uids) <= 50),
  messages    integer not null check (messages between 0 and 50),
  outcome     public.audit_outcome not null,
  reason      text check (reason is null or char_length(reason) between 1 and 200),
  constraint mail_grant_uses_refusal_has_reason check (outcome = 'allowed' or reason is not null)
);

create index if not exists mail_grant_uses_key_at_idx on public.mail_grant_uses (api_key_id, at desc);
create index if not exists mail_grant_uses_grant_idx on public.mail_grant_uses (grant_id) where grant_id is not null;

comment on table public.mail_grant_uses is
  '(ADR-0026 D5, D6) — one row per mail_grant_use() call: what Atlas listed, read or drafted (UIDs, never content), or why it was refused. The Sentinel page reads it; the 10-calls-a-minute limit counts it.';

-- 4. RLS and privileges ---------------------------------------------------------------------------------
alter table public.mail_agent_accounts enable row level security;
alter table public.mail_grants enable row level security;
alter table public.mail_grant_uses enable row level security;

revoke all on public.mail_agent_accounts from public, anon, authenticated, service_role;
revoke all on public.mail_grants         from public, anon, authenticated, service_role;
revoke all on public.mail_grant_uses     from public, anon, authenticated, service_role;
grant select on public.mail_agent_accounts, public.mail_grants, public.mail_grant_uses
  to authenticated, service_role;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'mail_agent_accounts'
                 and policyname = 'admin_read') then
    create policy admin_read on public.mail_agent_accounts for select to authenticated
      using ((select public.is_admin()));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'mail_grants'
                 and policyname = 'admin_read') then
    create policy admin_read on public.mail_grants for select to authenticated
      using ((select public.is_admin()));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'mail_grant_uses'
                 and policyname = 'admin_read') then
    create policy admin_read on public.mail_grant_uses for select to authenticated
      using ((select public.is_admin()));
  end if;
end
$$;

-- 5. only Atlas's global key may hold a mail scope ---------------------------------------------------------
create or replace function public.api_keys_mail_scopes_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not (new.scopes && array['mail:read', 'mail:draft']) then
    return new;
  end if;
  if new.mandate_id is not null then
    raise exception 'api_keys: a mandate key cannot hold a mail scope (ADR-0026 A1)' using errcode = '42501';
  end if;
  if new.agent_id is null or not exists (select 1 from public.agents a
                                          where a.id = new.agent_id and a.slug = 'atlas') then
    raise exception 'api_keys: only Atlas''s key may hold a mail scope (ADR-0026 D1)' using errcode = '42501';
  end if;
  if 'mail:draft' = any (new.scopes) and not ('mail:read' = any (new.scopes)) then
    raise exception 'api_keys: mail:draft needs mail:read' using errcode = '23514';
  end if;
  return new;
end;
$$;

comment on function public.api_keys_mail_scopes_guard() is
  '(ADR-0026 A1) — BEFORE INSERT/UPDATE on api_keys: mail:read / mail:draft only on a global key (no mandate) whose agent is atlas; mail:draft only with mail:read.';

drop trigger if exists api_keys_mail_scopes_guard on public.api_keys;
create trigger api_keys_mail_scopes_guard
  before insert or update of scopes, agent_id, mandate_id on public.api_keys
  for each row execute function public.api_keys_mail_scopes_guard();

-- Audit a change to a key's mail scopes (who: the owner through RLS, or a superuser by hand).
create or replace function public.api_keys_mail_scopes_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old text[] := case when tg_op = 'UPDATE'
                       then array(select s from unnest(old.scopes) s where s like 'mail:%' order by s)
                       else '{}'::text[] end;
  v_new text[] := array(select s from unnest(new.scopes) s where s like 'mail:%' order by s);
begin
  if v_old is distinct from v_new then
    insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
    values (case when public.is_admin() then 'owner' else 'system' end::public.audit_actor_kind,
            'api_key.mail_scopes', 'api_key:' || new.id, 'allowed',
            jsonb_build_object('key_prefix', new.key_prefix, 'from', to_jsonb(v_old), 'to', to_jsonb(v_new)));
  end if;
  return null;
end;
$$;

comment on function public.api_keys_mail_scopes_audit() is
  'AFTER INSERT/UPDATE OF scopes on api_keys: one audit row (api_key.mail_scopes) when the key''s mail scopes change.';

drop trigger if exists api_keys_mail_scopes_audit on public.api_keys;
create trigger api_keys_mail_scopes_audit
  after insert or update of scopes on public.api_keys
  for each row execute function public.api_keys_mail_scopes_audit();

-- At most one live key holds mail:read, so "Atlas's key" is never ambiguous.
create unique index if not exists api_keys_one_mail_key
  on public.api_keys ((true)) where 'mail:read' = any (scopes) and revoked_at is null;

-- 6. a suspended or revoked key loses its windows, in the same transaction --------------------------------
-- Runs inside kill_switch(): one plain UPDATE, nothing that can raise on a valid row.
create or replace function public.api_keys_close_mail_grants()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_reason text := case when new.revoked_at is not null then 'key_revoked' else 'key_suspended' end;
begin
  update public.mail_grants
     set status        = case when status = 'pending' then 'refused' else 'closed' end::public.mail_grant_status,
         closed_at     = now(),
         closed_reason = v_reason
   where api_key_id = new.id
     and status in ('pending', 'open');
  return null;
end;
$$;

comment on function public.api_keys_close_mail_grants() is
  '(ADR-0026 D2) — AFTER UPDATE on api_keys when suspended_at or revoked_at becomes set: the key''s open windows close and its pending request is refused (key_suspended / key_revoked). Resuming the key reopens nothing.';

drop trigger if exists api_keys_close_mail_grants on public.api_keys;
create trigger api_keys_close_mail_grants
  after update of suspended_at, revoked_at on public.api_keys
  for each row
  when ((old.suspended_at is null and new.suspended_at is not null)
        or (old.revoked_at is null and new.revoked_at is not null))
  execute function public.api_keys_close_mail_grants();

-- 7. internal: is this key Atlas's live mail key? -----------------------------------------------------------
create or replace function public.mail_key_check(p_key_hash text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  k public.api_keys%rowtype;
begin
  if p_key_hash is null or p_key_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'reason', 'unknown_key');
  end if;
  select * into k from public.api_keys where key_hash = p_key_hash;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'unknown_key');
  end if;
  if k.revoked_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'key_revoked', 'key_id', k.id, 'key_prefix', k.key_prefix);
  end if;
  if k.suspended_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'key_suspended', 'key_id', k.id, 'key_prefix', k.key_prefix);
  end if;
  if k.mandate_id is not null or not ('mail:read' = any (k.scopes))
     or not exists (select 1 from public.agents a where a.id = k.agent_id and a.slug = 'atlas' and a.active) then
    return jsonb_build_object('ok', false, 'reason', 'not_mail_key', 'key_id', k.id, 'key_prefix', k.key_prefix,
                              'agent_id', k.agent_id);
  end if;
  return jsonb_build_object('ok', true, 'key_id', k.id, 'key_prefix', k.key_prefix, 'agent_id', k.agent_id,
                            'can_draft', 'mail:draft' = any (k.scopes));
end;
$$;

comment on function public.mail_key_check(text) is
  'Internal: {ok, reason?, key_id, key_prefix, agent_id, can_draft} for a key hash. ok only for a live global key with mail:read whose agent is atlas and active. Reasons: unknown_key, key_revoked, key_suspended, not_mail_key. No grants: called by the mail_grant_* functions only.';

-- 8. The owner: which accounts Atlas may be given --------------------------------------------------------------
create or replace function public.mail_account_set_atlas_access(p_account_id uuid, p_allowed boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'mail_account_set_atlas_access: an admin session is required' using errcode = '42501';
  end if;
  if p_allowed is null or not exists (select 1 from public.mail_accounts where id = p_account_id) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if p_allowed then
    insert into public.mail_agent_accounts (account_id, allowed_by)
    values (p_account_id, (select auth.uid()))
    on conflict (account_id) do nothing;
  else
    delete from public.mail_agent_accounts where account_id = p_account_id;
    -- A window on this account stops covering it at once: mail_grant_use re-reads this table.
  end if;

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('owner', 'mail.atlas_access', 'mail_account:' || p_account_id, 'allowed',
          jsonb_build_object('allowed', p_allowed));
  return jsonb_build_object('ok', true, 'account_id', p_account_id, 'allowed', p_allowed);
end;
$$;

comment on function public.mail_account_set_atlas_access(uuid, boolean) is
  '(ADR-0026 D1) — admin only: lets Atlas be given windows on one mail account, or takes that back (effective at the next call). Audited (mail.atlas_access).';

-- 9. Atlas asks (through the Agent API, service_role) ---------------------------------------------------------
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
  '(ADR-0026 D2) — service_role (the Agent API, with the caller''s key hash): records a pending request for a window. Refused unless the key is Atlas''s live mail key, every account is allowed for Atlas, minutes 1–120, and no other request is waiting (one lapses after 15 min). Audited either way. Never opens a window.';

-- 10. The owner decides (their session; since migration 118 also torrelume's bot) --------------------------------------
create or replace function public.mail_grant_decide(
  p_grant_id uuid,
  p_allow    boolean,
  p_minutes  integer default null,
  p_scope    public.mail_grant_scope default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  g         public.mail_grants%rowtype;
  v_minutes integer;
  v_scope   public.mail_grant_scope;
begin
  if not public.is_admin() then
    raise exception 'mail_grant_decide: an admin session is required' using errcode = '42501';
  end if;

  select * into g from public.mail_grants where id = p_grant_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if g.status <> 'pending' then
    return jsonb_build_object('ok', false, 'reason', 'not_pending', 'status', g.status);
  end if;
  if g.pending_until <= now() then
    update public.mail_grants
       set status = 'refused', closed_at = now(), closed_reason = 'pending_expired'
     where id = g.id;
    return jsonb_build_object('ok', false, 'reason', 'pending_expired');
  end if;
  if p_allow is null then
    return jsonb_build_object('ok', false, 'reason', 'invalid_decision');
  end if;

  if not p_allow then
    update public.mail_grants
       set status = 'refused', decided_via = 'web', decided_at = now(), closed_at = now(),
           closed_reason = 'refused'
     where id = g.id;
    insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
    values ('owner', 'mail.grant_decide', 'mail_grant:' || g.id, 'allowed',
            jsonb_build_object('allow', false, 'via', 'web'));
    return jsonb_build_object('ok', true, 'grant_id', g.id, 'status', 'refused');
  end if;

  v_minutes := coalesce(p_minutes, g.minutes);
  v_scope := coalesce(p_scope, g.scope);
  if v_minutes not between 1 and 120 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_minutes');
  end if;
  -- The requested scope or less: never content on a headers request.
  if v_scope = 'content' and g.scope = 'headers' then
    return jsonb_build_object('ok', false, 'reason', 'scope_wider_than_requested');
  end if;

  update public.mail_grants
     set status = 'open', scope = v_scope, minutes = v_minutes, decided_via = 'web', decided_at = now(),
         opened_at = now(), expires_at = now() + make_interval(mins => v_minutes)
   where id = g.id;

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('owner', 'mail.grant_decide', 'mail_grant:' || g.id, 'allowed',
          jsonb_build_object('allow', true, 'via', 'web', 'scope', v_scope, 'minutes', v_minutes));

  return jsonb_build_object('ok', true, 'grant_id', g.id, 'status', 'open', 'scope', v_scope,
                            'expires_at', now() + make_interval(mins => v_minutes));
end;
$$;

comment on function public.mail_grant_decide(uuid, boolean, integer, public.mail_grant_scope) is
  '(ADR-0026 D2) — admin only (is_admin(); service_role and the Agent API are refused): allows or refuses a pending request. Allowing opens the window for p_minutes (default: as asked, 1–120) with the requested scope or a narrower one; decided_via web. Audited.';

-- 11. The owner opens a window first (in Mail: "Let Atlas read") -------------------------------------------------------
create or replace function public.mail_grant_open(
  p_account_ids uuid[],
  p_scope       public.mail_grant_scope,
  p_minutes     integer default 30,
  p_note        text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_key  uuid;
  v_ids  uuid[];
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_id   uuid;
begin
  if not public.is_admin() then
    raise exception 'mail_grant_open: an admin session is required' using errcode = '42501';
  end if;

  select array_agg(distinct x order by x) into v_ids from unnest(p_account_ids) x where x is not null;
  if v_ids is null or cardinality(v_ids) > 10 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_accounts');
  end if;
  if exists (select 1 from unnest(v_ids) x
              where not exists (select 1 from public.mail_agent_accounts m where m.account_id = x)) then
    return jsonb_build_object('ok', false, 'reason', 'account_not_allowed');
  end if;
  if p_scope is null then
    return jsonb_build_object('ok', false, 'reason', 'invalid_scope');
  end if;
  if p_minutes is null or p_minutes not between 1 and 120 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_minutes');
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_note');
  end if;

  select k.id into v_key
    from public.api_keys k join public.agents a on a.id = k.agent_id
   where 'mail:read' = any (k.scopes) and k.revoked_at is null and k.suspended_at is null
     and k.mandate_id is null and a.slug = 'atlas' and a.active;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no_mail_key');
  end if;

  insert into public.mail_grants (api_key_id, account_ids, scope, minutes, reason, opened_by, status,
                                  decided_via, decided_at, opened_at, expires_at)
  values (v_key, v_ids, p_scope, p_minutes, v_note, 'owner', 'open', 'web', now(), now(),
          now() + make_interval(mins => p_minutes))
  returning id into v_id;

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('owner', 'mail.grant_open', 'mail_grant:' || v_id, 'allowed',
          jsonb_build_object('scope', p_scope, 'minutes', p_minutes, 'account_ids', to_jsonb(v_ids)));

  return jsonb_build_object('ok', true, 'grant_id', v_id, 'status', 'open', 'scope', p_scope,
                            'expires_at', now() + make_interval(mins => p_minutes));
end;
$$;

comment on function public.mail_grant_open(uuid[], public.mail_grant_scope, integer, text) is
  '(ADR-0026 D2.4) — admin only: opens a window for Atlas''s live mail key on allowed accounts, 1–120 minutes, without a request. Audited.';

-- 12. The owner closes a window (or refuses a waiting request) ----------------------------------------------------------
create or replace function public.mail_grant_close(p_grant_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  g public.mail_grants%rowtype;
begin
  if not public.is_admin() then
    raise exception 'mail_grant_close: an admin session is required' using errcode = '42501';
  end if;
  select * into g from public.mail_grants where id = p_grant_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if g.status not in ('pending', 'open') then
    return jsonb_build_object('ok', false, 'reason', 'not_open', 'status', g.status);
  end if;

  update public.mail_grants
     set status = case when g.status = 'pending' then 'refused' else 'closed' end::public.mail_grant_status,
         decided_via = case when g.status = 'pending' then 'web'::public.mail_grant_decided_via else decided_via end,
         decided_at = case when g.status = 'pending' then now() else decided_at end,
         closed_at = now(),
         closed_reason = case when g.status = 'pending' then 'refused' else 'owner' end
   where id = g.id;

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('owner', 'mail.grant_close', 'mail_grant:' || g.id, 'allowed',
          jsonb_build_object('was', g.status));
  return jsonb_build_object('ok', true, 'grant_id', g.id,
                            'status', case when g.status = 'pending' then 'refused' else 'closed' end);
end;
$$;

comment on function public.mail_grant_close(uuid) is
  '(ADR-0026 D2) — admin only: closes an open window (closed_reason owner) or refuses a waiting request. Audited.';

-- 13. every mail call: check the window and count what it used (the Agent API, service_role) -------------------------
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
  '(ADR-0026 D2–D6, D9) — service_role (the Agent API, before each IMAP call, with the caller''s key hash): allowed only for Atlas''s live mail key, an account allowed for Atlas, under 10 calls a minute, inside an open unexpired window on that account whose scope covers the action (list: any; body, draft: content; draft also needs mail:draft and a window the owner opened, not a schedule), with 20 bodies / 10 drafts per window at most, counted in messages. Writes one mail_grant_uses row and one audit_log row either way (UIDs, never content).';

-- 14. grants ---------------------------------------------------------------------------------------------------
revoke all on function public.api_keys_mail_scopes_guard()  from public, anon, authenticated, service_role;
revoke all on function public.api_keys_mail_scopes_audit()  from public, anon, authenticated, service_role;
revoke all on function public.api_keys_close_mail_grants()  from public, anon, authenticated, service_role;
revoke all on function public.mail_key_check(text)          from public, anon, authenticated, service_role;
revoke all on function public.mail_account_set_atlas_access(uuid, boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.mail_grant_request(text, uuid[], public.mail_grant_scope, integer, text)
  from public, anon, authenticated, service_role;
revoke all on function public.mail_grant_decide(uuid, boolean, integer, public.mail_grant_scope)
  from public, anon, authenticated, service_role;
revoke all on function public.mail_grant_open(uuid[], public.mail_grant_scope, integer, text)
  from public, anon, authenticated, service_role;
revoke all on function public.mail_grant_close(uuid) from public, anon, authenticated, service_role;
revoke all on function public.mail_grant_use(text, uuid, text, integer, text, bigint[])
  from public, anon, authenticated, service_role;

-- The owner's cookie session (each checks is_admin() itself; on the allowlist in supabase/hardening).
grant execute on function public.mail_account_set_atlas_access(uuid, boolean) to authenticated;
grant execute on function public.mail_grant_decide(uuid, boolean, integer, public.mail_grant_scope) to authenticated;
grant execute on function public.mail_grant_open(uuid[], public.mail_grant_scope, integer, text) to authenticated;
grant execute on function public.mail_grant_close(uuid) to authenticated;
-- The Agent API (server code, service_role).
grant execute on function public.mail_grant_request(text, uuid[], public.mail_grant_scope, integer, text) to service_role;
grant execute on function public.mail_grant_use(text, uuid, text, integer, text, bigint[]) to service_role;
