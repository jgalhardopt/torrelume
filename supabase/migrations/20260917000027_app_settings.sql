-- docs/01-DATA-MODEL.md §9.12 · ADR-0010
--
-- Lets the owner choose the models in the app. Until now the triage provider and model came from
-- environment variables (ATLAS_LLM_PROVIDER, GEMINI_MODEL, DEEPSEEK_MODEL), so every change was a
-- redeploy.
--
-- One small key/value table for owner-editable application settings. `value` is jsonb so each
-- setting carries its own shape (validated by Zod in `src/lib/settings/*`, never by SQL);
-- `key` is a dotted name (`llm.triage`). API keys themselves NEVER go here — they stay in the
-- environment; a setting only names which provider/model to use.

create table if not exists public.app_settings (
  key        text primary key check (key ~ '^[a-z][a-z0-9_.-]{1,80}$'),
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);

comment on table public.app_settings is
  'Owner-editable app settings. key = dotted name (llm.triage); value = jsonb validated in code. Never secrets.';

alter table public.app_settings enable row level security;

-- Same shape as every other table (20260916000006_rls.sql): the admin session does everything,
-- anon nothing; the service role bypasses RLS for server-side reads.
drop policy if exists admin_all on public.app_settings;
create policy admin_all on public.app_settings
  for all to authenticated
  using (public.is_admin())
  with check (public.is_admin());

revoke all on public.app_settings from anon;

-- updated_at maintenance — the same moddatetime trigger every other table uses
-- (20260916000004_triggers.sql).
drop trigger if exists app_settings_set_updated_at on public.app_settings;
create trigger app_settings_set_updated_at
  before update on public.app_settings
  for each row execute function extensions.moddatetime(updated_at);
