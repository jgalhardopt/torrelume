-- docs/adr/0028-correio-v2.md D5 · docs/01-DATA-MODEL.md §9.19
--
-- Mail tags, kept in torrelume and never written to the mail server: they look the same for every
-- account and do not show in other mail apps.
--
--   mail_tags ──< mail_message_tags >── mail_accounts
--
-- A tagged message is keyed by its account and **Message-ID** (stable when it moves between folders);
-- mailbox + UID are a hint for opening it. The row keeps only what listing it needs without the
-- server: sender, subject, date. Never the body (ADR-0026 / ADR-0027 D4 / ADR-0028 D5).
--
-- Access: admin only, the house shape (RLS on, one admin_all policy with the admin check as an
-- InitPlan; privileges narrowed from the default ALL). No function. Rules write through
-- the service role.
--
-- Idempotent.

create table if not exists public.mail_tags (
  id         uuid primary key default gen_random_uuid(),
  name       text not null check (char_length(btrim(name)) between 1 and 40 and name !~ '[\r\n]'),
  created_at timestamptz not null default now()
);
create unique index if not exists mail_tags_name_key on public.mail_tags (lower(btrim(name)));

comment on table public.mail_tags is
  '(ADR-0028 D5) — Mail tags, kept in torrelume only. Admin-only RLS.';

create table if not exists public.mail_message_tags (
  account_id uuid not null references public.mail_accounts(id) on delete cascade,
  message_id text not null check (char_length(message_id) <= 998 and message_id ~ '^<[^<>\s]+>$'),
  tag_id     uuid not null references public.mail_tags(id) on delete cascade,
  -- Where it was when tagged; a hint (a UID changes when the message moves).
  mailbox    text not null check (char_length(mailbox) between 1 and 1000),
  uid        bigint not null check (uid > 0),
  -- Headers only, for listing a tag without the server.
  from_addr  text check (from_addr is null or char_length(from_addr) <= 320),
  from_name  text check (from_name is null or char_length(from_name) <= 200),
  subject    text check (subject is null or char_length(subject) <= 998),
  sent_at    timestamptz,
  created_at timestamptz not null default now(),
  primary key (account_id, message_id, tag_id)
);
create index if not exists mail_message_tags_tag_idx on public.mail_message_tags (tag_id, sent_at desc);

comment on table public.mail_message_tags is
  '(ADR-0028 D5) — a tag on one message (account + Message-ID); headers only, never the body.';

do $$
declare
  t text;
begin
  foreach t in array array['mail_tags', 'mail_message_tags']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated, service_role', t);
    execute format('drop policy if exists admin_all on public.%I', t);
    execute format($p$create policy admin_all on public.%I
                        for all to authenticated
                        using ((select public.is_admin()))
                        with check ((select public.is_admin()))$p$, t);
  end loop;
end $$;
