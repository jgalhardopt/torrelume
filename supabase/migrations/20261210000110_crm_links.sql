-- docs/adr/0027-contacts-and-conversations.md (A2) · docs/adr/0028-correio-v2.md D6 (A6)
-- · docs/01-DATA-MODEL.md §9.22
--
-- Links between the agenda, Mail and the people of ADR-0027:
--
--   calendar_events ──< calendar_event_contacts >── contacts     (who took part; both cascade)
--   mail_rules.link_project_id → projects                         (rule action "Link to project")
--
-- Participants are torrelume's own record of who a meeting was with. They are never attendees of the
-- invitation (ADR-0023: the invite goes to the owner's own calendar only), so the calendar service, its
-- schemas and the ICS never see this table. "How did it go?" logs a `meeting` interaction with
-- `calendar_event_id` set (the column exists since 103) and the participants as its people.
--
-- A rule that links to a project writes the ADR-0027 D4 email interaction (headers only, unique per
-- project and Message-ID). `link_project_id` is `on delete set null` like `tag_id`; the action
-- check now counts it, so a rule whose only action is the link is valid.
--
-- Fix for 108 (ADR-0028 A6): a rule whose only action was a tag made deleting that tag fail (the
-- `set null` left the rule without an action, 23514); a link-only rule would do the same to its
-- project. Now the check allows a rule without an action when it is disabled, and a `before
-- delete` trigger on `mail_tags` and `projects` disables every rule whose only action is the row
-- going away, so the `set null` that follows passes. The rule survives, disabled; "Rules" shows it
-- as "Off — no action" and it cannot be switched on until it has an action again.
--
-- Access: admin only, the house shape. One trigger function (security invoker, empty search_path,
-- execute revoked from public/anon/authenticated, as supabase/hardening requires). Idempotent.

-- 1. calendar_event_contacts ----------------------------------------------------------------------------
create table if not exists public.calendar_event_contacts (
  event_id   uuid not null references public.calendar_events(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (event_id, contact_id)
);

create index if not exists calendar_event_contacts_contact_idx
  on public.calendar_event_contacts (contact_id);

comment on table public.calendar_event_contacts is
  '(ADR-0027 A2) — who took part in an agenda event. torrelume only: never invitation attendees. Admin-only RLS.';

alter table public.calendar_event_contacts enable row level security;
revoke all on public.calendar_event_contacts from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.calendar_event_contacts to authenticated, service_role;
drop policy if exists admin_all on public.calendar_event_contacts;
create policy admin_all on public.calendar_event_contacts
  for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

-- 2. mail_rules: "Link to project" -----------------------------------------------------------------------
alter table public.mail_rules
  add column if not exists link_project_id uuid references public.projects(id) on delete set null;

-- The action check counts the new action and lets a disabled rule have none (see the trigger
-- below). Drop and create again (a check cannot be altered); in one transaction with the column, so
-- no moment exists without it. Every existing row already has one of the older actions.
alter table public.mail_rules drop constraint if exists mail_rules_has_action;
alter table public.mail_rules add constraint mail_rules_has_action check (
  tag_id is not null or mark_read or move_to is not null or link_project_id is not null
  or not enabled);

comment on column public.mail_rules.link_project_id is
  '(ADR-0028 D6) — "Link to project": a match creates the email interaction (headers only) on this project.';

-- 3. Deleting a rule's only action disables the rule ------------------------------------------------
-- Runs before the row goes, so the foreign key's `set null` that follows finds the rule disabled and
-- the action check holds. Security invoker: it runs as whoever deletes (the admin session or the
-- service role), under the same RLS as a direct update.
create or replace function public.mail_rules_disable_without_action()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_table_name = 'mail_tags' then
    update public.mail_rules
       set enabled = false
     where tag_id = old.id and enabled
       and not mark_read and move_to is null and link_project_id is null;
  elsif tg_table_name = 'projects' then
    update public.mail_rules
       set enabled = false
     where link_project_id = old.id and enabled
       and tag_id is null and not mark_read and move_to is null;
  end if;
  return old;
end;
$$;

revoke execute on function public.mail_rules_disable_without_action() from public, anon, authenticated;

drop trigger if exists mail_tags_disable_rules on public.mail_tags;
create trigger mail_tags_disable_rules
  before delete on public.mail_tags
  for each row execute function public.mail_rules_disable_without_action();

drop trigger if exists projects_disable_mail_rules on public.projects;
create trigger projects_disable_mail_rules
  before delete on public.projects
  for each row execute function public.mail_rules_disable_without_action();
