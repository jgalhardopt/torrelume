-- ADR-0026 D10 (amendment A6) · docs/01-DATA-MODEL.md §9.17
--
-- Atlas and mail: the owner decides a request with one tap in Telegram, on torrelume's own bot
-- (TORRELUME_BOT_TOKEN, in the app's environment on the server only). The app sends the message when Atlas
-- asks; each button carries a single-use nonce; a poller on the server (outbound getUpdates, no
-- webhook) hands the taps to the app, which checks the Telegram user and calls the function below.
--
--   who               torrelume_bot_nonces   torrelume_bot_messages / _state   functions
--   anon              nothing               nothing                          nothing
--   authenticated     nothing               nothing                          nothing (the owner decides in
--                                                                            the app: mail_grant_decide)
--   service_role      nothing               select, insert, update           mail_grant_bot_issue,
--                                                                            mail_grant_bot_decide
--
-- 1. torrelume_bot_nonces: one row per button. Only the SHA-256 of the nonce is stored; the plaintext
--    lives in the button's callback_data in the owner's chat and nowhere else (never in the Agent API,
--    never in a log). Each row binds one request (grant_id) to one exact decision (allow + the
--    request's scope + minutes, or refuse) and expires with the request (pending_until, 15 min).
--    The functions hash the plaintext themselves, so a stored hash alone decides nothing.
-- 2. torrelume_bot_messages: the Telegram message of each request (chat id, message id), so the app can
--    edit it to the outcome after a tap, a decision in the app or the request lapsing.
-- 3. torrelume_bot_state: the poller's getUpdates offset (one row), so a restart of the poller or a
--    recreated app container never replays a tap. (A replay would be harmless anyway: a nonce is
--    single-use.)
-- 4. mail_grant_decide_core(): the body of 102's mail_grant_decide, with `decided_via` as a
--    parameter. mail_grant_decide (the owner's session, `web`) and mail_grant_bot_decide (a tap,
--    `telegram_torrelume`) both call it, so a tap gets the same caps as the app: pending and inside its
--    15 minutes, 1–120 minutes, the requested scope or less. mail_grant_decide keeps its signature,
--    its admin check and its answers. The core is callable by nobody.
-- 5. mail_grant_bot_issue(grant, buttons): stores the buttons' nonces for one waiting request, once.
-- 6. mail_grant_bot_decide(nonce): one tap. Refused when the nonce is unknown, used or expired, or
--    when the button's scope is not exactly the request's (a `content` button on a headers request,
--    or a headers button on a content request: D10 issues neither). Otherwise decides through the
--    core and spends every button of that request, so a second tap does nothing. Who tapped is
--    checked in the app before this is called (from.id = TELEGRAM_ADMIN_CHAT_ID, ADR-0026 D10).
--
-- Idempotent: `if not exists`, `create or replace`, guarded policies.

-- 1. the buttons ---------------------------------------------------------------------------------------
create table if not exists public.torrelume_bot_nonces (
  id          bigint generated always as identity primary key,
  grant_id    uuid not null references public.mail_grants (id) on delete cascade,
  nonce_hash  text not null unique check (nonce_hash ~ '^[0-9a-f]{64}$'),
  decision    text not null check (decision in ('allow', 'refuse')),
  scope       public.mail_grant_scope,
  minutes     integer check (minutes is null or minutes between 1 and 120),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz,
  constraint torrelume_bot_nonces_shape check (
    case decision
      when 'allow'  then scope is not null and minutes is not null
      when 'refuse' then scope is null and minutes is null
    end)
);

create index if not exists torrelume_bot_nonces_grant_idx on public.torrelume_bot_nonces (grant_id);

comment on table public.torrelume_bot_nonces is
  '(ADR-0026 D10, A6) — one row per one-tap button of torrelume''s bot: the SHA-256 of a single-use nonce bound to one request and one exact decision, expiring with the request. Written and spent only by mail_grant_bot_issue / mail_grant_bot_decide; no API role reads it.';

-- 2. the message of each request -------------------------------------------------------------------------
create table if not exists public.torrelume_bot_messages (
  grant_id    uuid primary key references public.mail_grants (id) on delete cascade,
  chat_id     bigint not null,
  message_id  bigint not null,
  sent_at     timestamptz not null default now(),
  -- When the message was edited to its final outcome (decided, lapsed). Null: still shows buttons.
  settled_at  timestamptz
);

create index if not exists torrelume_bot_messages_unsettled_idx
  on public.torrelume_bot_messages (sent_at) where settled_at is null;

comment on table public.torrelume_bot_messages is
  '(ADR-0026 D10, A6) — the Telegram message torrelume''s bot sent the owner for each request, so it can be edited to the outcome (a tap, a decision in the app, the request lapsing). service_role only.';

-- 3. the poller's offset ----------------------------------------------------------------------------------
create table if not exists public.torrelume_bot_state (
  id             smallint primary key default 1 check (id = 1),
  update_offset  bigint not null default 0 check (update_offset >= 0),
  updated_at     timestamptz not null default now()
);

insert into public.torrelume_bot_state (id) values (1) on conflict (id) do nothing;

comment on table public.torrelume_bot_state is
  '(ADR-0026 D10, A6) — one row: the next getUpdates offset of torrelume''s bot (the last update handled + 1), so the poller never replays a tap after a restart. service_role only.';

-- RLS on, nothing for anyone; service_role gets the two bookkeeping tables (it bypasses RLS). The
-- nonces are touched only through the definer functions below. No admin policy: the owner has no
-- screen for these, and the admin session has no reason to see a hash.
alter table public.torrelume_bot_nonces enable row level security;
alter table public.torrelume_bot_messages enable row level security;
alter table public.torrelume_bot_state enable row level security;

revoke all on public.torrelume_bot_nonces   from public, anon, authenticated, service_role;
revoke all on public.torrelume_bot_messages from public, anon, authenticated, service_role;
revoke all on public.torrelume_bot_state    from public, anon, authenticated, service_role;
revoke all on sequence public.torrelume_bot_nonces_id_seq from public, anon, authenticated, service_role;
grant select, insert, update on public.torrelume_bot_messages to service_role;
grant select, update on public.torrelume_bot_state to service_role;

-- 4. the decision, shared by the app and the bot ------------------------------------------------------------
-- The body of 102's mail_grant_decide, unchanged but for `decided_via` (and the audit's `via`).
create or replace function public.mail_grant_decide_core(
  p_grant_id uuid,
  p_allow    boolean,
  p_minutes  integer,
  p_scope    public.mail_grant_scope,
  p_via      public.mail_grant_decided_via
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
  if p_via is null or p_via not in ('web', 'telegram_torrelume') then
    return jsonb_build_object('ok', false, 'reason', 'invalid_decision');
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
       set status = 'refused', decided_via = p_via, decided_at = now(), closed_at = now(),
           closed_reason = 'refused'
     where id = g.id;
    insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
    values ('owner', 'mail.grant_decide', 'mail_grant:' || g.id, 'allowed',
            jsonb_build_object('allow', false, 'via', p_via));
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
     set status = 'open', scope = v_scope, minutes = v_minutes, decided_via = p_via, decided_at = now(),
         opened_at = now(), expires_at = now() + make_interval(mins => v_minutes)
   where id = g.id;

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('owner', 'mail.grant_decide', 'mail_grant:' || g.id, 'allowed',
          jsonb_build_object('allow', true, 'via', p_via, 'scope', v_scope, 'minutes', v_minutes));

  return jsonb_build_object('ok', true, 'grant_id', g.id, 'status', 'open', 'scope', v_scope,
                            'expires_at', now() + make_interval(mins => v_minutes));
end;
$$;

comment on function public.mail_grant_decide_core(uuid, boolean, integer, public.mail_grant_scope, public.mail_grant_decided_via) is
  '(ADR-0026 D2, D10, A6) — the decision itself, for mail_grant_decide (web, the owner''s session) and mail_grant_bot_decide (telegram_torrelume, a tap): pending and inside its 15 minutes, 1–120 minutes, the requested scope or less. Checks no caller: executable by nobody, only through those two.';

-- 102's function, now a gate in front of the core (signature, admin check and answers unchanged).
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
begin
  if not public.is_admin() then
    raise exception 'mail_grant_decide: an admin session is required' using errcode = '42501';
  end if;
  return public.mail_grant_decide_core(p_grant_id, p_allow, p_minutes, p_scope, 'web');
end;
$$;

comment on function public.mail_grant_decide(uuid, boolean, integer, public.mail_grant_scope) is
  '(ADR-0026 D2) — admin only (is_admin(); service_role and the Agent API are refused): allows or refuses a pending request. Allowing opens the window for p_minutes (default: as asked, 1–120) with the requested scope or a narrower one; decided_via web. Audited. The decision itself is mail_grant_decide_core, shared with the one-tap path.';

-- 5. the buttons of one request --------------------------------------------------------------------------------
-- p_buttons: [{"nonce": "<plaintext>", "decision": "allow", "minutes": 30}, …, {"nonce": …, "decision": "refuse"}]
-- The scope of an allow button is the request's own: the caller cannot choose it.
create or replace function public.mail_grant_bot_issue(p_grant_id uuid, p_buttons jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  g        public.mail_grants%rowtype;
  b        jsonb;
  v_nonce  text;
  v_dec    text;
  v_min    integer;
  v_n      integer;
begin
  select * into g from public.mail_grants where id = p_grant_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if g.status <> 'pending' or g.opened_by <> 'atlas' or g.pending_until <= now() then
    return jsonb_build_object('ok', false, 'reason', 'not_pending');
  end if;
  if exists (select 1 from public.torrelume_bot_nonces n where n.grant_id = g.id) then
    return jsonb_build_object('ok', false, 'reason', 'already_issued');
  end if;
  if p_buttons is null or jsonb_typeof(p_buttons) <> 'array' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_buttons');
  end if;
  v_n := jsonb_array_length(p_buttons);
  if v_n not between 2 and 6
     or (select count(*) from jsonb_array_elements(p_buttons) e where e ->> 'decision' = 'refuse') <> 1 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_buttons');
  end if;

  for b in select * from jsonb_array_elements(p_buttons) loop
    v_nonce := b ->> 'nonce';
    v_dec := b ->> 'decision';
    -- 32 random bytes in base64url are 43 characters; callback_data holds 64 bytes at most.
    if v_nonce is null or v_nonce !~ '^[A-Za-z0-9_-]{32,60}$' or v_dec is null
       or v_dec not in ('allow', 'refuse') then
      raise exception 'mail_grant_bot_issue: invalid button' using errcode = '22023';
    end if;
    if v_dec = 'allow' then
      v_min := case when jsonb_typeof(b -> 'minutes') = 'number' then (b ->> 'minutes')::numeric::integer end;
      if v_min is null or v_min not between 1 and 120 then
        raise exception 'mail_grant_bot_issue: invalid minutes' using errcode = '22023';
      end if;
    end if;
    insert into public.torrelume_bot_nonces (grant_id, nonce_hash, decision, scope, minutes, expires_at)
    values (g.id, encode(extensions.digest(v_nonce, 'sha256'), 'hex'), v_dec,
            case when v_dec = 'allow' then g.scope end,
            case when v_dec = 'allow' then v_min end,
            g.pending_until);
  end loop;

  return jsonb_build_object('ok', true, 'grant_id', g.id, 'buttons', v_n, 'expires_at', g.pending_until);
exception
  when invalid_parameter_value or unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'invalid_buttons');
end;
$$;

comment on function public.mail_grant_bot_issue(uuid, jsonb) is
  '(ADR-0026 D10, A6) — service_role (the app, when Atlas''s request arrives): stores the SHA-256 of each button''s nonce for one waiting request Atlas made, once (2–6 buttons, exactly one refuse; allow buttons take the request''s scope and 1–120 minutes), expiring with the request. Answers {ok, reason?}; never returns a nonce or a hash.';

-- 6. one tap --------------------------------------------------------------------------------------------------
create or replace function public.mail_grant_bot_decide(p_nonce text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  n        public.torrelume_bot_nonces%rowtype;
  g        public.mail_grants%rowtype;
  v_out    jsonb;
  v_reason text;
begin
  if p_nonce is null or p_nonce !~ '^[A-Za-z0-9_-]{32,60}$' then
    return jsonb_build_object('ok', false, 'reason', 'unknown_nonce');
  end if;
  select * into n from public.torrelume_bot_nonces
   where nonce_hash = encode(extensions.digest(p_nonce, 'sha256'), 'hex')
   for update;
  if not found then
    v_reason := 'unknown_nonce';
  elsif n.used_at is not null then
    v_reason := 'nonce_used';
  elsif n.expires_at <= now() then
    v_reason := 'nonce_expired';
  else
    select * into g from public.mail_grants where id = n.grant_id for update;
    -- D10: a button grants exactly the scope it names, and it names the request's scope. A
    -- mismatch either way (content on headers, headers on content) is refused, not narrowed. Only
    -- while the request still waits: once decided (the owner narrowed it in the app, say) or lapsed, the
    -- core answers not_pending / pending_expired and the buttons are spent.
    if n.decision = 'allow' and g.status = 'pending' and g.pending_until > now()
       and g.scope is distinct from n.scope then
      v_reason := 'scope_mismatch';
    end if;
  end if;

  if v_reason is not null then
    insert into public.audit_log (actor_kind, action, resource, outcome, reason, metadata)
    values ('owner', 'mail.grant_decide',
            case when n.grant_id is null then 'mail_grants' else 'mail_grant:' || n.grant_id end,
            'refused', v_reason, jsonb_build_object('via', 'telegram_torrelume'));
    return jsonb_build_object('ok', false, 'reason', v_reason, 'grant_id', n.grant_id);
  end if;

  v_out := public.mail_grant_decide_core(n.grant_id, n.decision = 'allow', n.minutes, n.scope,
                                         'telegram_torrelume');

  -- Decided now, decided before (in the app) or lapsed: every button of this request is spent.
  if (v_out ->> 'ok')::boolean or v_out ->> 'reason' in ('not_pending', 'pending_expired') then
    update public.torrelume_bot_nonces set used_at = now() where grant_id = n.grant_id and used_at is null;
  end if;

  return v_out || jsonb_build_object('grant_id', n.grant_id, 'decision', n.decision);
end;
$$;

comment on function public.mail_grant_bot_decide(text) is
  '(ADR-0026 D10, A6) — service_role (the app, for a tap the poller handed over whose Telegram user is the owner): hashes the nonce, refuses it unknown / used / expired or when the button''s scope is not exactly the request''s (scope_mismatch), else decides through mail_grant_decide_core with decided_via telegram_torrelume and spends every button of the request. Answers the core''s {ok, reason?, status, expires_at} plus grant_id and decision. Refusals are audited (mail.grant_decide, refused).';

-- 7. grants ---------------------------------------------------------------------------------------------------
revoke all on function public.mail_grant_decide_core(uuid, boolean, integer, public.mail_grant_scope, public.mail_grant_decided_via)
  from public, anon, authenticated, service_role;
revoke all on function public.mail_grant_bot_issue(uuid, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.mail_grant_bot_decide(text) from public, anon, authenticated, service_role;
grant execute on function public.mail_grant_bot_issue(uuid, jsonb) to service_role;
grant execute on function public.mail_grant_bot_decide(text) to service_role;

-- 102's grant on mail_grant_decide still holds (create or replace keeps it); restated.
revoke all on function public.mail_grant_decide(uuid, boolean, integer, public.mail_grant_scope)
  from public, anon, authenticated, service_role;
grant execute on function public.mail_grant_decide(uuid, boolean, integer, public.mail_grant_scope) to authenticated;
