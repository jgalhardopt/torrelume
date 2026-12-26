-- ADR-0021 D2b, D6 · docs/01-DATA-MODEL.md §9.14.12
--
-- Claude Code pack, part 1 of 2: where a session's lifecycle is kept, and the second window reset.
--
--   060 agent_sessions + usage_ledger.seven_day_resets_at      061 the two RPCs and their grants
--
-- The pack's command hooks (integrations/claude-code/hooks/*.sh) report a Claude Code session's lifecycle
-- to /api/hooks/claude-code with the session's mandate key: SessionStart, SessionEnd, Stop and the
-- TaskCreated/TaskCompleted *counts*. Hooks record lifecycle and usage only; they never mirror Claude's own
-- todo items into torrelume tasks (sessions manage torrelume tasks explicitly through the MCP server), so a
-- todo arrives here as a counter and nothing else, never its subject.
--
-- What a row may hold is deliberately small: Claude Code's session id, the mandate (and its agent),
-- a project of the mandate or null, the linked torrelume task or null, the **basename** of the working
-- directory (never a path), how it started and ended, when, and the last event. No prompt, no
-- transcript path, no message text: the columns' checks refuse a path (`/`, `\`) and control
-- characters, and the RPC (061) takes nothing else.
--
-- Written only by agent_session_event (061, security definer). RLS on; the admin reads; service_role
-- reads (server code); no API role writes. Not readable by torrelume_sentinel: supabase/tests/020 pins
-- the exact list of tables that role can reach, and this is not one of them.
--
-- Re-runnable like 037–046: `if not exists`, guarded constraints, drop-then-create for policies.

-- 1. agent_sessions ---------------------------------------------------------------------------------
create table if not exists public.agent_sessions (
  id                uuid primary key default gen_random_uuid(),
  -- Restrict: mandates are never deleted (039), and a session must keep naming the one it ran under.
  mandate_id        uuid not null references public.mandates(id) on delete restrict,
  agent_id          uuid not null references public.agents(id) on delete restrict,
  -- Claude Code's `session_id` (a UUID today). Scoped per mandate: a key from another mandate that
  -- learns this id cannot touch the row.
  client_session_id text not null
    check (client_session_id ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$'),
  client            text not null default 'claude_code' check (client in ('claude_code')),
  project_id        uuid references public.projects(id) on delete set null,
  -- The torrelume task the session works on (env TORRELUME_TASK_ID in the hooks), when there is one.
  task_id           uuid references public.tasks(id) on delete set null,
  -- Basename of the working directory only (`my-app`), never a path.
  cwd_name          text check (cwd_name is null or (char_length(cwd_name) between 1 and 100
                                                     and cwd_name !~ '[/\\[:cntrl:]]')),
  start_source      text check (start_source is null
                                or start_source in ('startup', 'resume', 'clear', 'compact', 'fork')),
  -- Model id as Claude Code names it, `[1m]`-style suffixes included.
  model             text check (model is null or model ~ '^[A-Za-z0-9][][A-Za-z0-9._:/@-]{0,119}$'),
  -- Null when the first event seen was not SessionStart (torrelume was unreachable at the start).
  started_at        timestamptz,
  -- The latest start or resume (compaction excluded): the Stop check counts updates since then.
  last_start_at     timestamptz,
  first_seen_at     timestamptz not null default now(),
  ended_at          timestamptz,
  end_reason        text check (end_reason is null or end_reason ~ '^[a-z][a-z_]{0,39}$'),
  last_event        text not null
    check (last_event in ('session_start', 'session_end', 'stop', 'task_event')),
  last_event_at     timestamptz not null default now(),
  event_count       integer not null default 0 check (event_count >= 0),
  todos_created     integer not null default 0 check (todos_created >= 0),
  todos_completed   integer not null default 0 check (todos_completed >= 0),
  -- Set once, the first time the Stop reminder fired: the pack reminds at most once per session.
  stop_reminded_at  timestamptz,
  constraint agent_sessions_once unique (mandate_id, client_session_id),
  constraint agent_sessions_ended_after check (ended_at is null or ended_at >= first_seen_at)
);

comment on table public.agent_sessions is
  'One row per Claude Code session reported by the hooks of the Claude Code pack (ADR-0021 D6): session id, mandate, project or null, task or null, cwd basename (never a path), start/end, last event, todo counts, stop reminder. Never a prompt or message. Written only by agent_session_event().';
comment on column public.agent_sessions.client_session_id is
  'Claude Code''s session_id. Unique per mandate.';
comment on column public.agent_sessions.cwd_name is
  'Basename of the session''s working directory; a path (/ or \) or control characters are refused.';
comment on column public.agent_sessions.stop_reminded_at is
  'When the Stop hook last made Claude continue to update its torrelume task; set at most once per session.';

-- The new-session cap (≤ 60 per mandate per rolling hour, 061) and the session list of the Sentinel page.
create index if not exists agent_sessions_mandate_seen_idx
  on public.agent_sessions (mandate_id, first_seen_at desc);
create index if not exists agent_sessions_last_event_idx on public.agent_sessions (last_event_at desc);

alter table public.agent_sessions enable row level security;

-- Supabase's default privileges grant ALL on a new public table to anon, authenticated and
-- service_role: take them back, then give exactly the two readers.
revoke all on public.agent_sessions from public, anon, authenticated, service_role;
grant select on public.agent_sessions to authenticated, service_role;

drop policy if exists admin_read on public.agent_sessions;
create policy admin_read on public.agent_sessions
  for select to authenticated
  using (public.is_admin());

-- 2. usage_ledger: the 7-day window's reset ----------------------------------------------------------
-- The status line reports two windows, each with its own reset (`rate_limits.five_hour.resets_at`,
-- `rate_limits.seven_day.resets_at`). 040 has one `resets_at`; for `claude_statusline` rows it holds
-- the five-hour window's reset and this column the seven-day one. Same rule as 040's window columns:
-- only the subscription meter carries them.
alter table public.usage_ledger add column if not exists seven_day_resets_at timestamptz;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'usage_ledger_seven_day_resets_subscription') then
    alter table public.usage_ledger
      add constraint usage_ledger_seven_day_resets_subscription
      check (meter = 'subscription' or seven_day_resets_at is null);
  end if;
end $$;

comment on column public.usage_ledger.resets_at is
  'Subscription meter: when the sampled window resets. For claude_statusline rows the five-hour window; the seven-day one is seven_day_resets_at.';
comment on column public.usage_ledger.seven_day_resets_at is
  'claude_statusline rows: when the seven-day window resets (rate_limits.seven_day.resets_at). Subscription meter only.';
