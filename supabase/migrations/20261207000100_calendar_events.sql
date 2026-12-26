-- docs/adr/0023-calendar-invites.md · docs/01-DATA-MODEL.md §9.16
--
-- The in-app calendar: the table. torrelume keeps its own agenda and mails every event to the owner's own
-- address as an iTIP invitation (RFC 5546: METHOD:REQUEST to create or change, METHOD:CANCEL to remove),
-- sent over SMTP from the address in CALENDAR_FROM (src/lib/calendar). Accepting the invite puts the event
-- in the owner's own calendar; nothing comes back (one way, ADR-0023 D2).
--
--   100 calendar_events (this file)     101 mandate capabilities calendar.read / calendar.write
--
-- One row per event, keyed for the outside world by `uid` (`<uuid>@<this install's UID domain>`, stable for
-- the event's life) and versioned by `sequence` (+1 on every change mailed out, so the calendar that
-- accepted it replaces its copy). Cancelling is a status, not a delete: the row is what the CANCEL is
-- built from.
--
-- All-day events (ADR-0023 D6): `starts_at` is the first day's local midnight in `timezone`,
-- `ends_at` the **last** day's local midnight (inclusive; a one-day event has ends_at = starts_at).
-- The ICS builder turns that into DATE values with the exclusive DTEND RFC 5545 wants. Timed events
-- need ends_at > starts_at.
--
-- Reminders: Gmail ignores VALARM in invitations it receives, so the reminder that must fire comes
-- from torrelume (a timer on the server → Atlas → Telegram). `remind_at` is when; `reminded_at` is
-- set once it went out (idempotent), and the partial index answers "due now" cheaply.
--
-- Access: admin only, the house shape (RLS on, one `admin_all` policy for `authenticated` with the
-- admin check as an InitPlan, 088). Agents never touch the table: the Agent API and the MCP tools
-- run with the service role and check the key's scope / mandate capability in TypeScript.
-- Privileges are narrowed from Supabase's default ALL the way 039 does. No new function, so nothing
-- new for anon to execute (supabase/tests/050-rls-and-grants.test.sql checks that).
--
-- Idempotent (`if not exists`, drop-then-create for trigger and policy, membership check before the
-- publication).

-- 1. table ----------------------------------------------------------------------------------------------
create table if not exists public.calendar_events (
  id              uuid primary key default gen_random_uuid(),
  -- The iCalendar UID. Written by src/lib/calendar/service.ts as `<id>@<UID domain>`
  -- (CALENDAR_UID_DOMAIN, else the host of the site address); the check keeps it a plain addr-spec-like token (no CR/LF or spaces that would break the ICS line).
  uid             text not null unique
                  check (uid ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}@[A-Za-z0-9.-]{1,253}$'),
  sequence        integer not null default 0 check (sequence >= 0),
  title           text not null check (char_length(btrim(title)) between 1 and 200),
  description_md  text check (description_md is null or char_length(description_md) <= 8000),
  location        text check (location is null or char_length(location) <= 300),
  starts_at       timestamptz not null,
  ends_at         timestamptz not null,
  all_day         boolean not null default false,
  -- IANA zone the event is shown and mailed in. Only Europe/Lisbon gets TZID + VTIMEZONE in the ICS;
  -- any other zone is mailed in UTC (ADR-0023 D6).
  timezone        text not null default 'Europe/Lisbon'
                  check (timezone ~ '^[A-Za-z][A-Za-z0-9_+-]*(/[A-Za-z0-9_+-]+){0,2}$' and char_length(timezone) <= 64),
  remind_at       timestamptz,
  reminded_at     timestamptz,
  status          text not null default 'scheduled' check (status in ('scheduled', 'cancelled')),
  invite_status   text not null default 'pending' check (invite_status in ('pending', 'sent', 'failed')),
  -- Last send error, truncated by the writer; never a credential (src/lib/calendar/mail.ts).
  invite_error    text check (invite_error is null or char_length(invite_error) <= 1000),
  invite_sent_at  timestamptz,
  -- Context links. `set null`: an archived or deleted project/task never takes the event with it.
  project_id      uuid references public.projects(id) on delete set null,
  task_id         uuid references public.tasks(id) on delete set null,
  -- 'owner' (the UI) or the agent's slug (Agent API / MCP). Display and audit only.
  created_by      text not null check (created_by ~ '^[a-z0-9][a-z0-9_:-]{0,63}$'),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint calendar_events_ends_after_start check (
    case when all_day then ends_at >= starts_at else ends_at > starts_at end
  )
);

comment on table public.calendar_events is
  '(ADR-0023) — torrelume''s own agenda. Each event is mailed to the owner''s own address as an iTIP invite (REQUEST / CANCEL) from the address in CALENDAR_FROM; one way, torrelume is the source of truth. Admin-only RLS; agents go through the Agent API / MCP with the service role.';
comment on column public.calendar_events.uid is
  'iCalendar UID, `<id>@<this install''s UID domain>`, stable for the event''s life: every REQUEST/CANCEL for it carries the same one.';
comment on column public.calendar_events.sequence is
  'iCalendar SEQUENCE: 0 on create, +1 on each change mailed out (update with an invite-relevant field, cancel).';
comment on column public.calendar_events.ends_at is
  'Timed: exclusive end (> starts_at). All-day: local midnight of the LAST day, inclusive (>= starts_at); the ICS DTEND is the day after.';
comment on column public.calendar_events.remind_at is
  'When torrelume reminds the owner on Telegram (via Atlas). Gmail ignores VALARM in received invites, so this is the reminder that fires.';
comment on column public.calendar_events.reminded_at is
  'Set once the reminder went out; null again when remind_at changes. The reminder job selects remind_at <= now() and reminded_at is null.';
comment on column public.calendar_events.invite_status is
  'pending (not sent yet), sent, failed (invite_error says why; the event itself is saved).';
comment on column public.calendar_events.created_by is
  '''owner'' for the UI, else the agent slug that created it. Display and audit only, never access control.';

-- 2. indexes --------------------------------------------------------------------------------------------
-- The agenda reads a window by start; the reminder job reads what is due and not yet sent.
create index if not exists calendar_events_starts_at_idx
  on public.calendar_events (starts_at);
create index if not exists calendar_events_remind_due_idx
  on public.calendar_events (remind_at)
  where reminded_at is null and status = 'scheduled';
create index if not exists calendar_events_task_idx
  on public.calendar_events (task_id) where task_id is not null;

-- 3. updated_at -----------------------------------------------------------------------------------------
drop trigger if exists calendar_events_set_updated_at on public.calendar_events;
create trigger calendar_events_set_updated_at
  before update on public.calendar_events
  for each row execute function extensions.moddatetime(updated_at);

-- 4. RLS and grants -------------------------------------------------------------------------------------
alter table public.calendar_events enable row level security;

revoke all on public.calendar_events from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.calendar_events to authenticated;
grant select, insert, update, delete on public.calendar_events to service_role;

drop policy if exists admin_all on public.calendar_events;
create policy admin_all on public.calendar_events
  for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- 5. Realtime -------------------------------------------------------------------------------------------
-- An event Atlas creates has to appear on an open /calendario without a refresh; RLS applies to
-- Realtime, so only the admin session receives it. Not idempotent by itself, hence the check.
do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'calendar_events'
  ) then
    alter publication supabase_realtime add table public.calendar_events;
  end if;
end $$;
