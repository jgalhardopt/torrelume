-- docs/adr/0008-project-media-tags-links-archive.md · docs/01-DATA-MODEL.md §9 · docs/01 §5
--
-- Same shape as 20260916000006_rls.sql: RLS on, one admin_all policy per table for
-- `authenticated` gated by public.is_admin(), and every privilege revoked from anon. Guests,
-- agents, Atlas and the purge cron never use anon/authenticated -- server code uses the service
-- role (which bypasses RLS) and enforces scope in TypeScript.
--
-- archive_purge_queue gets the same policy so the admin can inspect a stuck purge from the app,
-- but nothing in the browser writes it: the rows come from a trigger and leave via the service
-- role.

alter table public.tags                enable row level security;
alter table public.project_tags        enable row level security;
alter table public.project_links       enable row level security;
alter table public.task_attachments    enable row level security;
alter table public.archive_purge_queue enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array[
    'tags','project_tags','project_links','task_attachments','archive_purge_queue'
  ] loop
    execute format('drop policy if exists admin_all on public.%I', t);
    execute format(
      'create policy admin_all on public.%I for all to authenticated using (public.is_admin()) with check (public.is_admin())',
      t
    );
    -- anon holds no policy at all, and no grants either.
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- archive_purge_queue uses `generated always as identity`, so PostgREST/authenticated never need
-- the sequence; no usage is granted here on purpose.
