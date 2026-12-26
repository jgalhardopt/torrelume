-- ADR-0026 D9 (amendment A5) · docs/01-DATA-MODEL.md §9.17
--
-- Atlas and mail: Atlas saves a reply draft in the Drafts folder of an account an open window covers.
-- Migration 102 already counts drafts: mail_grant_use(…, 'draft', …) checks Atlas's live key,
-- `mail:draft`, an allowed account, 10 calls a minute, an open `content` window the owner opened
-- (never a schedule) and 10 drafts per window, and writes the mail_grant_uses + audit_log rows.
-- What it cannot do is D9's "In-Reply-To set from a message Atlas read in that window", with its
-- own refused row, nor keep the draft's Message-ID. This adds:
--
--   1. mail_grant_uses.draft_message_id: the Message-ID of the draft a `draft` row saved (or would
--      have saved). Never the text, the subject or a recipient.
--   2. mail_draft_use(key_hash, account, folder, reply_uid, draft_message_id): the one call the
--      Agent API makes before it touches Vault or IMAP for a draft. It refuses, with its own
--      mail_grant_uses + audit_log rows (reason `reply_not_read`), a reply to a message whose text
--      Atlas did not read (an allowed `body` row with that UID, account and folder) in the window
--      the draft would be charged to; otherwise it hands over to mail_grant_use(…, 'draft', 1, …),
--      unchanged, and stamps the Message-ID on the row that wrote.
--
-- mail_grant_use is not replaced here: migration 115 replaces it to fold repeated refusals, and a
-- second replacement would undo whichever ran first. Calling it keeps one copy of the checks. This file
-- replaces none of 115's functions, so it may run before or after 115.
--
-- Idempotent: `add column if not exists`, `create or replace`.

-- 1. the draft's Message-ID on its row -----------------------------------------------------------------------
alter table public.mail_grant_uses add column if not exists draft_message_id text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'mail_grant_uses_draft_message_id_check'
                 and conrelid = 'public.mail_grant_uses'::regclass) then
    alter table public.mail_grant_uses
      add constraint mail_grant_uses_draft_message_id_check
      check (draft_message_id is null
             or (action = 'draft' and char_length(draft_message_id) between 3 and 250));
  end if;
end
$$;

comment on column public.mail_grant_uses.draft_message_id is
  '(ADR-0026 D9, A5) — on a draft row: the Message-ID of the draft Atlas saved (allowed) or tried to save (refused). Set only by mail_draft_use(). Never the text, subject or recipients.';

-- 2. a draft: the reply must be to a message Atlas read in that window ---------------------------------------
create or replace function public.mail_draft_use(
  p_key_hash         text,
  p_account_id       uuid,
  p_folder           text,
  p_reply_uid        bigint,
  p_draft_message_id text
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_key     jsonb := public.mail_key_check(p_key_hash);
  v_key_id  uuid := (v_key ->> 'key_id')::uuid;
  v_target  uuid;
  v_refusal text;
  v_result  jsonb;
  v_last_id bigint;
begin
  if p_folder is null or char_length(p_folder) not between 1 and 200
     or p_reply_uid is null or p_reply_uid not between 1 and 4294967295
     or p_draft_message_id is null or char_length(p_draft_message_id) not between 3 and 250
     or p_draft_message_id !~ '^<[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+>$' then
    v_refusal := 'invalid_request';
  elsif (v_key ->> 'ok')::boolean and (v_key ->> 'can_draft')::boolean
        and exists (select 1 from public.mail_agent_accounts m where m.account_id = p_account_id)
        -- Under the 10-a-minute limit: a refusal written here must not let a loop of unread UIDs
        -- past it. Over it, mail_grant_use answers rate_limited.
        and (select count(*) from public.mail_grant_uses u
              where u.api_key_id = v_key_id and u.at > now() - interval '1 minute') < 10 then
    -- The window mail_grant_use would charge this draft to: the same filter and the same order as
    -- its own pick (migration 102 §13). Only when there is one does "not read" decide; with none,
    -- mail_grant_use gives the real reason (no_open_window, scope_headers_only, window_limit_reached).
    select c.id into v_target
      from public.mail_grants c
     where c.api_key_id = v_key_id and c.status = 'open' and c.expires_at > now()
       and p_account_id = any (c.account_ids)
       and c.scope = 'content'
       and c.decided_via <> 'schedule'
       and c.drafts_saved + 1 <= 10
     order by c.expires_at desc
     limit 1;

    -- "Read" = Atlas was given the text (an allowed `body` row), in that window, of that UID in
    -- that folder of that account. A header row (search, mail_get without content) does not count.
    if v_target is not null and not exists (
         select 1 from public.mail_grant_uses u
          where u.grant_id = v_target and u.api_key_id = v_key_id and u.account_id = p_account_id
            and u.action = 'body' and u.outcome = 'allowed' and u.folder = p_folder
            and p_reply_uid = any (u.uids)) then
      v_refusal := 'reply_not_read';
    end if;
  end if;

  if v_refusal is not null then
    insert into public.mail_grant_uses (grant_id, api_key_id, account_id, action, folder, uids, messages,
                                        outcome, reason, draft_message_id)
    values (v_target, v_key_id, p_account_id, 'draft',
            case when p_folder is not null and char_length(p_folder) between 1 and 200 then p_folder end,
            case when p_reply_uid between 1 and 4294967295 then array[p_reply_uid] end,
            1, 'refused', v_refusal,
            case when char_length(p_draft_message_id) between 3 and 250 then p_draft_message_id end);

    insert into public.audit_log (actor_kind, actor_key_prefix, actor_agent_id, action, resource, outcome,
                                  reason, metadata)
    values ('agent', v_key ->> 'key_prefix', (v_key ->> 'agent_id')::uuid, 'mail.draft',
            'mail_account:' || coalesce(p_account_id::text, 'none'), 'refused', v_refusal,
            jsonb_build_object('grant_id', v_target, 'messages', 1, 'folder', left(p_folder, 200),
                               'uids', case when p_reply_uid between 1 and 4294967295
                                            then jsonb_build_array(p_reply_uid) end,
                               'draft_message_id', left(p_draft_message_id, 250)));

    return jsonb_build_object('ok', false, 'reason', v_refusal);
  end if;

  -- Everything else is mail_grant_use's: key, mail:draft, account, rate, window, scope, schedule, 10 a window.
  select coalesce(max(x.id), 0) into v_last_id from public.mail_grant_uses x;
  v_result := public.mail_grant_use(p_key_hash, p_account_id, 'draft', 1, p_folder, array[p_reply_uid]);

  -- The row that call wrote: newer than any row before the call, this transaction's (`at` defaults
  -- to now(), the transaction's start), this key's, a draft. A refusal folded into an earlier row
  -- (migration 115, A3) writes none, and that earlier row is left alone.
  update public.mail_grant_uses u
     set draft_message_id = p_draft_message_id
   where u.id = (select max(x.id) from public.mail_grant_uses x
                  where x.id > v_last_id and x.at = now() and x.action = 'draft'
                    and x.api_key_id is not distinct from v_key_id
                    and x.account_id is not distinct from p_account_id);

  return v_result;
end;
$$;

comment on function public.mail_draft_use(text, uuid, text, bigint, text) is
  '(ADR-0026 D9, A5) — service_role (the Agent API, before Vault and IMAP, with the caller''s key hash): a reply draft by Atlas. Refused (reply_not_read, own mail_grant_uses + audit_log rows) when the window the draft would be charged to has no allowed body read of that UID in that folder and account; otherwise mail_grant_use(key, account, ''draft'', 1, folder, {uid}) decides and writes, and the row gets the draft''s Message-ID. Never the text.';

revoke all on function public.mail_draft_use(text, uuid, text, bigint, text)
  from public, anon, authenticated, service_role;
-- The Agent API (server code, service_role).
grant execute on function public.mail_draft_use(text, uuid, text, bigint, text) to service_role;
