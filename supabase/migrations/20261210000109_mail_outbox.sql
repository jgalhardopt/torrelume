-- docs/adr/0028-correio-v2.md D4 (+ A5) · docs/01-DATA-MODEL.md §9.21
--
-- Scheduled sending ("Schedule send"). The server builds the message at once and keeps it until
-- it goes: a row in `mail_outbox` and the raw `.eml` in the private storage bucket `mail-outbox`
-- (`<account id>/<row id>.eml`). A scheduler outside the app (docs/dev/cron-routes.md)
-- calls POST /api/cron/mail-outbox every minute; each due row is claimed with a conditional update
-- (`set status = 'sending' where id = … and status = 'queued'`), so a message is never sent twice.
--
--   queued ──claim──▶ sending ──SMTP ok──▶ sent        (the .eml is deleted)
--     │                  └──SMTP error / interrupted──▶ failed (the .eml is kept)
--     ├──> 24 h late──▶ failed ("late", the .eml is kept)
--     └──Cancel / Edit──▶ cancelled (the .eml is deleted; Edit first files it in Drafts)
--   failed ──Send now──▶ sending …   failed ──Cancel──▶ cancelled
--
-- The stored message has no Bcc header (a sent message never has one): the SMTP envelope is kept
-- here (`envelope_to` = To + Cc + Bcc) and To/Cc/Bcc separately for the list and for "Edit".
-- `subject` and the addresses are stored only for "Scheduled"; the cron route logs counts only.
--
-- Access: admin only, the house shape (the list is read with the owner's session). Sending, the claim
-- and the bucket are service role only (ADR-0028 D7): the bucket gets no storage.objects policy.
-- No function. Idempotent.

create table if not exists public.mail_outbox (
  id           uuid primary key,
  account_id   uuid not null references public.mail_accounts(id) on delete cascade,
  send_at      timestamptz not null,
  status       text not null default 'queued'
               check (status in ('queued', 'sending', 'sent', 'failed', 'cancelled')),
  to_addrs     text[] not null default '{}',
  cc_addrs     text[] not null default '{}',
  bcc_addrs    text[] not null default '{}',
  envelope_to  text[] not null check (cardinality(envelope_to) between 1 and 150),
  subject      text not null default '' check (char_length(subject) <= 998),
  message_id   text not null check (char_length(message_id) between 3 and 998),
  storage_path text check (storage_path is null or char_length(storage_path) between 1 and 200),
  size_bytes   integer not null check (size_bytes > 0),
  -- Why it failed, in the owner's words (never an address or a subject).
  reason       text check (reason is null or char_length(reason) <= 500),
  claimed_at   timestamptz,
  sent_at      timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  -- A message waiting to go (or that can still be sent by hand) has its stored copy.
  constraint mail_outbox_copy_kept check (
    status not in ('queued', 'sending', 'failed') or storage_path is not null),
  constraint mail_outbox_sent_stamped check (status <> 'sent' or sent_at is not null),
  constraint mail_outbox_sending_stamped check (status <> 'sending' or claimed_at is not null)
);

-- The cron's "due" query and the "Scheduled" list.
create index if not exists mail_outbox_due_idx on public.mail_outbox (send_at)
  where status = 'queued';
create index if not exists mail_outbox_open_idx on public.mail_outbox (status, send_at)
  where status in ('queued', 'sending', 'failed');
create index if not exists mail_outbox_account_idx on public.mail_outbox (account_id);

comment on table public.mail_outbox is
  '(ADR-0028 D4) — scheduled mail: one row per message, the raw .eml in the private bucket mail-outbox until it is sent or cancelled. Claimed per row by status (queued → sending), so nothing is sent twice.';

drop trigger if exists mail_outbox_set_updated_at on public.mail_outbox;
create trigger mail_outbox_set_updated_at
  before update on public.mail_outbox
  for each row execute function extensions.moddatetime(updated_at);

alter table public.mail_outbox enable row level security;
revoke all on public.mail_outbox from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.mail_outbox to authenticated, service_role;
drop policy if exists admin_all on public.mail_outbox;
create policy admin_all on public.mail_outbox
  for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- The bucket: private, service role only (no storage.objects policy). 32 MB: 20 MB of attachments
-- grow to 27.6 MB as base64 with line breaks, plus up to ~2 MB of HTML and text (ADR-0028 A5).
-- Guarded like 017 for a plain Postgres without the storage schema.
do $storage$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'storage: schema not present; skipping bucket mail-outbox';
    return;
  end if;
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('mail-outbox', 'mail-outbox', false, 33554432, array['message/rfc822'])
  on conflict (id) do update
    set public = false,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;
end $storage$;
