-- docs/01-DATA-MODEL.md §3
-- Tables, constraints and indexes, in dependency order.

-- identity ------------------------------------------------------------------
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text not null unique,
  role        text not null default 'viewer' check (role in ('admin','viewer')),
  created_at  timestamptz not null default now()
);
comment on table public.profiles is 'Admin identity. One row per auth user; role = admin unlocks every RLS policy.';

-- executors -----------------------------------------------------------------
create table if not exists public.agents (
  id               uuid primary key default gen_random_uuid(),
  slug             text not null unique,          -- 'dev','ops','atlas','owner'
  name             text not null,
  kind             public.agent_kind not null,
  hermes_profile   text,                          -- for kind = 'ai'
  telegram_chat_id text,
  active           boolean not null default true,
  created_at       timestamptz not null default now()
);
comment on table public.agents is 'Human and AI executors. hermes_profile maps an AI agent to a Hermes fleet profile.';

create table if not exists public.api_keys (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,                     -- 'make', 'n8n', 'hermes:dev', 'atlas'
  key_hash     text not null unique,              -- sha256(key)
  key_prefix   text not null,                     -- first 8 chars, shown in UI
  scopes       text[] not null default '{}',      -- 'ingest','agent:read','agent:act'
  agent_id     uuid references public.agents(id) on delete set null,
  last_used_at timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz not null default now()
);
comment on table public.api_keys is 'Machine credentials. Only the sha256 hash is stored; the plaintext key is shown once.';

-- graph ---------------------------------------------------------------------
create table if not exists public.projects (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique,
  name        text not null,
  summary     text,                               -- one line under the node title
  context_md  text not null default '',           -- what the project is
  goals_md    text not null default '',           -- what done looks like
  status      text not null default 'active' check (status in ('active','paused','archived')),
  position_x  double precision not null default 0,
  position_y  double precision not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  archived_at timestamptz
);
comment on table public.projects is 'Nodes on the neural canvas. position_x/y are React Flow canvas coordinates.';

create table if not exists public.project_edges (
  id         uuid primary key default gen_random_uuid(),
  source_id  uuid not null references public.projects(id) on delete cascade,
  target_id  uuid not null references public.projects(id) on delete cascade,
  kind       public.edge_kind not null default 'relates_to',
  label      text,
  created_at timestamptz not null default now(),
  constraint project_edges_unique unique (source_id, target_id, kind),
  constraint project_edges_no_self_loop check (source_id <> target_id)
);
create index if not exists project_edges_source_idx on public.project_edges (source_id);
create index if not exists project_edges_target_idx on public.project_edges (target_id);

-- work ----------------------------------------------------------------------
create table if not exists public.tasks (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid references public.projects(id) on delete cascade,   -- null = inbox (unfiled)
  parent_task_id  uuid references public.tasks(id) on delete cascade,
  title           text not null check (char_length(title) between 1 and 200),
  description_md  text not null default '',
  status          public.task_status not null default 'todo',
  priority        public.task_priority not null default 'medium',
  is_ai_blocker   boolean not null default false,  -- HITL: an agent waits on this
  assignee_type   public.assignee_type not null default 'unassigned',
  assignee_id     uuid references public.agents(id) on delete set null,
  origin          public.task_origin not null default 'ui',
  source          text,                            -- api_keys.name that created it
  external_ref    text,                            -- Hermes kanban task id
  idempotency_key text unique,                     -- from ingest payloads
  deadline_at     timestamptz,
  started_at      timestamptz,
  completed_at    timestamptz,
  sort_order      integer not null default 0,
  metadata        jsonb not null default '{}'::jsonb,
  result_md       text,                            -- what the agent delivered
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
comment on table public.tasks is 'Unit of work. project_id null = inbox. is_ai_blocker marks a HITL gate an agent is waiting on.';

create index if not exists tasks_project_status_idx on public.tasks (project_id, status);
create index if not exists tasks_open_priority_idx  on public.tasks (priority, deadline_at)
  where status not in ('done','cancelled');
create index if not exists tasks_hitl_idx           on public.tasks (is_ai_blocker)
  where is_ai_blocker and status not in ('done','cancelled');
create index if not exists tasks_external_ref_idx   on public.tasks (external_ref);
create index if not exists tasks_parent_idx         on public.tasks (parent_task_id);
create index if not exists tasks_assignee_idx       on public.tasks (assignee_id);

create table if not exists public.task_events (
  id         bigint generated always as identity primary key,
  task_id    uuid not null references public.tasks(id) on delete cascade,
  type       text not null,   -- 'created','status','assigned','comment','atlas.triaged','atlas.notified','delegated','guest.completed'
  actor      text not null,   -- 'admin', api key name, 'atlas', 'guest:<link id>'
  payload    jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists task_events_task_idx on public.task_events (task_id, created_at desc);
comment on table public.task_events is 'Append-only audit trail; also used to dedupe repeated ingest/notify events.';

create table if not exists public.approvals (
  id                  uuid primary key default gen_random_uuid(),
  task_id             uuid not null references public.tasks(id) on delete cascade,
  question            text not null,
  options             jsonb not null default '["approve","reject"]'::jsonb,
  decision            public.approval_decision not null default 'pending',
  answer_md           text,
  decided_via         public.decided_via,
  decided_at          timestamptz,
  telegram_message_id text,
  created_at          timestamptz not null default now()
);
create index if not exists approvals_task_idx on public.approvals (task_id);
create index if not exists approvals_pending_idx on public.approvals (created_at desc) where decision = 'pending';

create table if not exists public.atlas_decisions (
  id          uuid primary key default gen_random_uuid(),
  task_id     uuid not null references public.tasks(id) on delete cascade,
  model       text not null,
  verdict     public.atlas_verdict not null,
  summary     text not null,
  action      text,
  reasoning   text,
  tokens_in   integer,
  tokens_out  integer,
  notified_at timestamptz,
  channel     text,                  -- 'hermes','telegram-direct','briefing'
  created_at  timestamptz not null default now()
);
create index if not exists atlas_decisions_task_idx on public.atlas_decisions (task_id, created_at desc);

-- guests --------------------------------------------------------------------
create table if not exists public.share_links (
  id           uuid primary key default gen_random_uuid(),
  token_hash   text not null unique,              -- sha256(token || pepper)
  label        text not null,
  scope        public.share_scope not null,
  project_id   uuid references public.projects(id) on delete cascade,
  task_ids     uuid[],                            -- for scope = task_list
  can_complete boolean not null default true,
  expires_at   timestamptz,
  revoked_at   timestamptz,
  uses         integer not null default 0,
  last_used_at timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists share_links_project_idx on public.share_links (project_id);
