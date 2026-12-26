-- docs/adr/0027-contacts-and-conversations.md · docs/01-DATA-MODEL.md §9.18
--
-- Contacts and conversations: the people and organisations torrelume's projects involve, and one row per
-- conversation with them (a call, a meeting, an email, a message, a visit) with a brief summary and the
-- next step.
--
--   organizations ──< organization_domains          contacts ──< contact_emails
--   organizations ──< contacts                      projects ──< project_contacts >── contacts
--   interactions ──< interaction_contacts >── contacts
--   interactions → projects, calendar_events, tasks (follow-up), mail_accounts   (all `set null`)
--
-- Email addresses and domains are child rows, lowercased and unique, so "who sent this email?"
-- (which Mail asks to suggest a project) has one answer (ADR-0027 D2). An email linked to a project is
-- an interaction of kind `email` keyed by its Message-ID; the body is never stored (ADR-0027 D4). Roles
-- are free text checked in TypeScript against the settings list; kinds, directions and call outcomes are
-- fixed here (D3).
--
-- Access: admin only, the house shape (RLS on, one `admin_all` policy for `authenticated` with the
-- admin check as an InitPlan, 088; privileges narrowed from the default ALL as 039 / 100 do). Agents
-- never touch these tables: Atlas comes through the Agent API with the service role.
-- No new function, so nothing new for the allowlist in supabase/hardening and nothing for anon to execute.
--
-- Idempotent (`if not exists`, drop-then-create for triggers and policies).

-- 1. organizations --------------------------------------------------------------------------------------
create table if not exists public.organizations (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(btrim(name)) between 1 and 160),
  kind        text not null default 'client'
              check (kind in ('client', 'supplier', 'partner', 'public_body', 'other')),
  -- NIF / VAT number, stored without spaces, upper case (PT NIF = 9 digits; foreign VAT ids allowed).
  tax_id      text check (tax_id is null or tax_id ~ '^[A-Z0-9]{5,20}$'),
  website     text check (website is null or (char_length(website) <= 300 and website ~ '^https?://')),
  phone       text check (phone is null or phone ~ '^\+?[0-9][0-9 ]{5,24}$'),
  notes_md    text check (notes_md is null or char_length(notes_md) <= 8000),
  tags        text[] not null default '{}' check (cardinality(tags) <= 20),
  archived_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- One organisation per name, whatever the case or the outer spaces.
create unique index if not exists organizations_name_key
  on public.organizations (lower(btrim(name)));

comment on table public.organizations is
  '(ADR-0027) — clients, suppliers, partners, public bodies. Admin-only RLS; agents via the Agent API.';

-- 2. organization_domains -------------------------------------------------------------------------------
-- The email domains that identify an organisation's people (`studio.example`). Unique across
-- organisations; webmail domains are refused, since they identify nobody.
create table if not exists public.organization_domains (
  domain          text primary key
                  check (domain ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$'
                         and char_length(domain) <= 253
                         and domain not in ('gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.pt',
                                            'outlook.com', 'outlook.pt', 'live.com', 'live.com.pt', 'msn.com',
                                            'yahoo.com', 'yahoo.com.br', 'icloud.com', 'me.com', 'mac.com',
                                            'sapo.pt', 'aol.com', 'gmx.com', 'gmx.net', 'proton.me',
                                            'protonmail.com')),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_at      timestamptz not null default now()
);

create index if not exists organization_domains_org_idx on public.organization_domains (organization_id);

-- 3. contacts -------------------------------------------------------------------------------------------
create table if not exists public.contacts (
  id              uuid primary key default gen_random_uuid(),
  name            text not null check (char_length(btrim(name)) between 1 and 120),
  -- `set null`: deleting an organisation keeps its people.
  organization_id uuid references public.organizations(id) on delete set null,
  job_title       text check (job_title is null or char_length(job_title) <= 120),
  -- E.164-ish, digits and spaces, an optional leading +. A tel: link is built from it.
  phones          text[] not null default '{}'
                  check (cardinality(phones) <= 5
                         and array_position(phones, null) is null
                         and array_to_string(phones, '|') ~ '^(\+?[0-9][0-9 ]{5,24}(\||$))*$'),
  notes_md        text check (notes_md is null or char_length(notes_md) <= 8000),
  tags            text[] not null default '{}' check (cardinality(tags) <= 20),
  archived_at     timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists contacts_org_idx on public.contacts (organization_id) where organization_id is not null;
create index if not exists contacts_name_idx on public.contacts (lower(name));

comment on table public.contacts is
  '(ADR-0027) — the people torrelume''s projects involve. Emails in contact_emails (unique, lowercased). Admin-only RLS.';

-- 4. contact_emails -------------------------------------------------------------------------------------
-- One address belongs to one person: the sender lookup in Mail needs a single answer.
create table if not exists public.contact_emails (
  email      text primary key
             check (char_length(email) <= 320 and email = lower(email)
                    and email ~ '^[^@\s<>",;]+@[a-z0-9]([a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$'),
  contact_id uuid not null references public.contacts(id) on delete cascade,
  is_primary boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists contact_emails_contact_idx on public.contact_emails (contact_id);
create unique index if not exists contact_emails_one_primary
  on public.contact_emails (contact_id) where is_primary;

-- 5. project_contacts -----------------------------------------------------------------------------------
-- Who is involved in which project, and as what (HubSpot's association label). `role` is free
-- text (1–40) checked in TypeScript against the settings list; one principal contact per project.
create table if not exists public.project_contacts (
  project_id uuid not null references public.projects(id) on delete cascade,
  contact_id uuid not null references public.contacts(id) on delete cascade,
  role       text not null default 'cliente' check (char_length(btrim(role)) between 1 and 40),
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (project_id, contact_id)
);

create index if not exists project_contacts_contact_idx on public.project_contacts (contact_id);
create unique index if not exists project_contacts_one_primary
  on public.project_contacts (project_id) where is_primary;

-- 6. interactions ---------------------------------------------------------------------------------------
create table if not exists public.interactions (
  id                uuid primary key default gen_random_uuid(),
  kind              text not null check (kind in ('call', 'meeting', 'email', 'message', 'visit')),
  -- in = they reached the owner; out = the owner reached them. Calls, emails and messages only.
  direction         text check (direction in ('in', 'out')),
  occurred_at       timestamptz not null default now(),
  -- Minutes. Calls, meetings and visits only.
  duration_min      integer check (duration_min between 0 and 1440),
  -- HubSpot's fixed call outcomes. Calls only.
  outcome           text check (outcome in ('connected', 'no_answer', 'voicemail', 'busy', 'wrong_number')),
  subject           text check (subject is null or char_length(btrim(subject)) between 1 and 200),
  -- The owner's own words, never overwritten by Atlas (ADR-0027 D5).
  summary_md        text check (summary_md is null or char_length(summary_md) <= 4000),
  -- Atlas's brief summary (subject · what was said · decisions · next step); regenerable.
  ai_summary_md     text check (ai_summary_md is null or char_length(ai_summary_md) <= 4000),
  next_step         text check (next_step is null or char_length(btrim(next_step)) between 1 and 500),
  next_step_due     date,
  -- Context. `set null` everywhere: a conversation outlives the project, event, task or mail
  -- account it was attached to, and stays on the person's timeline (ADR-0027 D6).
  project_id        uuid references public.projects(id) on delete set null,
  calendar_event_id uuid references public.calendar_events(id) on delete set null,
  follow_up_task_id uuid references public.tasks(id) on delete set null,
  -- Email reference (kind = 'email'): headers only (ADR-0027 D4). The Message-ID is the stable key;
  -- mailbox + UID are a hint for opening it (a UID changes when the message moves).
  mail_account_id   uuid references public.mail_accounts(id) on delete set null,
  mail_message_id   text check (mail_message_id is null
                                or (char_length(mail_message_id) <= 998 and mail_message_id ~ '^<[^<>\s]+>$')),
  mail_mailbox      text check (mail_mailbox is null or char_length(mail_mailbox) <= 200),
  mail_uid          bigint check (mail_uid is null or mail_uid > 0),
  mail_from         text check (mail_from is null or char_length(mail_from) <= 320),
  source            text not null default 'text'
                    check (source in ('text', 'voice', 'atlas', 'transcript', 'mail')),
  -- 'owner' (the UI) or the agent's slug. Display and audit only, never access control.
  created_by        text not null check (created_by ~ '^[a-z0-9][a-z0-9_:-]{0,63}$'),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  constraint interactions_direction_by_kind check (
    case when kind in ('call', 'email', 'message') then direction is not null
         else direction is null end),
  constraint interactions_outcome_calls_only check (outcome is null or kind = 'call'),
  constraint interactions_duration_by_kind check (duration_min is null or kind in ('call', 'meeting', 'visit')),
  constraint interactions_mail_ref check (
    case when kind = 'email' then mail_message_id is not null
         else mail_account_id is null and mail_message_id is null and mail_mailbox is null
              and mail_uid is null and mail_from is null end),
  constraint interactions_due_needs_step check (next_step_due is null or next_step is not null)
);

-- The project timeline, the global timeline, the briefing's due next steps.
create index if not exists interactions_project_idx
  on public.interactions (project_id, occurred_at desc) where project_id is not null;
create index if not exists interactions_occurred_idx on public.interactions (occurred_at desc);
create index if not exists interactions_due_idx
  on public.interactions (next_step_due) where next_step_due is not null;
create index if not exists interactions_event_idx
  on public.interactions (calendar_event_id) where calendar_event_id is not null;
-- One email is linked to a project once.
create unique index if not exists interactions_mail_once_per_project
  on public.interactions (project_id, mail_message_id) where mail_message_id is not null;

comment on table public.interactions is
  '(ADR-0027) — one conversation (call, meeting, email, message, visit) with a brief summary and next step. Emails: headers + Message-ID only. Admin-only RLS; Atlas via the Agent API.';
comment on column public.interactions.summary_md is
  'The owner''s own words. Atlas never writes this column (ADR-0027 D5).';
comment on column public.interactions.ai_summary_md is
  'Atlas''s brief summary, regenerable: subject · what was said · decisions · next step.';

-- 7. interaction_contacts -------------------------------------------------------------------------------
create table if not exists public.interaction_contacts (
  interaction_id uuid not null references public.interactions(id) on delete cascade,
  contact_id     uuid not null references public.contacts(id) on delete cascade,
  primary key (interaction_id, contact_id)
);

create index if not exists interaction_contacts_contact_idx on public.interaction_contacts (contact_id);

-- 8. updated_at -----------------------------------------------------------------------------------------
drop trigger if exists organizations_set_updated_at on public.organizations;
create trigger organizations_set_updated_at
  before update on public.organizations
  for each row execute function extensions.moddatetime(updated_at);

drop trigger if exists contacts_set_updated_at on public.contacts;
create trigger contacts_set_updated_at
  before update on public.contacts
  for each row execute function extensions.moddatetime(updated_at);

drop trigger if exists interactions_set_updated_at on public.interactions;
create trigger interactions_set_updated_at
  before update on public.interactions
  for each row execute function extensions.moddatetime(updated_at);

-- 9. RLS and grants -------------------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array['organizations', 'organization_domains', 'contacts', 'contact_emails',
                           'project_contacts', 'interactions', 'interaction_contacts']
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
