-- docs/adr/0028-correio-v2.md D6 · docs/01-DATA-MODEL.md §9.20
--
-- Mail rules (filters), run by torrelume: when Mail opens and every 5 minutes from a timer on the
-- server. Each INBOX message is looked at once (`mail_rule_cursors`: per account, the INBOX
-- UIDVALIDITY and the last UID seen). A rule never forwards, replies or deletes: it may tag, mark read
-- and move. The action "Link to project" comes with migration 110.
--
--   mail_rules → mail_accounts (null = every account), mail_tags (set null)
--   mail_rule_cursors → mail_accounts
--
-- Conditions are "contains" (case-insensitive) on From / To / Subject and "has attachment"; a rule
-- needs at least one condition and one action. A move names a folder path, which only means
-- something for one account: `move_to` needs `account_id`.
--
-- Access: admin only, the house shape. The cron route runs with the service role. No function.
-- Idempotent.

create table if not exists public.mail_rules (
  id               uuid primary key default gen_random_uuid(),
  name             text not null check (char_length(btrim(name)) between 1 and 60),
  enabled          boolean not null default true,
  account_id       uuid references public.mail_accounts(id) on delete cascade,
  match            text not null default 'all' check (match in ('all', 'any')),
  from_contains    text check (from_contains is null or char_length(btrim(from_contains)) between 1 and 200),
  to_contains      text check (to_contains is null or char_length(btrim(to_contains)) between 1 and 200),
  subject_contains text check (subject_contains is null or char_length(btrim(subject_contains)) between 1 and 200),
  has_attachment   boolean,
  -- Actions.
  tag_id           uuid references public.mail_tags(id) on delete set null,
  mark_read        boolean not null default false,
  move_to          text check (move_to is null or char_length(move_to) between 1 and 1000),
  sort_order       integer not null default 0,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint mail_rules_has_condition check (
    from_contains is not null or to_contains is not null or subject_contains is not null
    or has_attachment is not null),
  constraint mail_rules_has_action check (tag_id is not null or mark_read or move_to is not null),
  constraint mail_rules_move_needs_account check (move_to is null or account_id is not null)
);
create index if not exists mail_rules_order_idx on public.mail_rules (sort_order, created_at);

comment on table public.mail_rules is
  '(ADR-0028 D6) — Mail filter rules: contains-conditions on From/To/Subject, has-attachment; actions tag, mark read, move. Never forward, reply or delete.';

drop trigger if exists mail_rules_set_updated_at on public.mail_rules;
create trigger mail_rules_set_updated_at
  before update on public.mail_rules
  for each row execute function extensions.moddatetime(updated_at);

create table if not exists public.mail_rule_cursors (
  account_id  uuid primary key references public.mail_accounts(id) on delete cascade,
  uidvalidity bigint not null check (uidvalidity > 0),
  last_uid    bigint not null check (last_uid >= 0),
  updated_at  timestamptz not null default now()
);

comment on table public.mail_rule_cursors is
  'Per account, the INBOX UIDVALIDITY and the last UID the rules looked at. A changed UIDVALIDITY restarts at the newest UID (old mail is not re-filtered).';

do $$
declare
  t text;
begin
  foreach t in array array['mail_rules', 'mail_rule_cursors']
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
