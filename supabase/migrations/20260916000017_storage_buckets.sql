-- docs/adr/0008-project-media-tags-links-archive.md · docs/01-DATA-MODEL.md §9
--
-- Two private buckets. Both are `public = false`, including project-covers: a cover can carry a
-- client logo or an unannounced project, and a public bucket URL is an unauthenticated,
-- unrevokable, crawlable link. Everything the browser renders is a short-lived signed URL minted
-- server-side with the service role -- the same "server decides, client never holds a key" rule
-- the guest share links follow (ADR-0006).
--
-- storage.objects already has RLS enabled by the platform. The two policies below give the
-- signed-in admin (public.is_admin(), 000006) full access to these two bucket prefixes and
-- nobody else any: anon gets no policy, non-admin authenticated fails the predicate, and every
-- guest-facing read is a signed URL produced by service-role code.
--
-- Guarded so the file is a no-op on a plain Postgres (a bare test database)
-- where the storage schema does not exist.

do $storage$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'storage: schema not present; skipping bucket + policy creation';
    return;
  end if;

  -- 10 MB. Covers and task media are optimised client-side before upload; the limit
  -- is the backstop, not the target.
  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values
    ('project-covers', 'project-covers', false, 10485760, array['image/*']),
    ('task-media',     'task-media',     false, 10485760, array['image/*','application/pdf','text/*'])
  on conflict (id) do nothing;

  if to_regclass('storage.objects') is null then
    raise notice 'storage: objects table not present; skipping policies';
    return;
  end if;

  execute 'drop policy if exists torrelume_admin_project_covers on storage.objects';
  execute $p$
    create policy torrelume_admin_project_covers on storage.objects
      for all to authenticated
      using      (bucket_id = 'project-covers' and public.is_admin())
      with check (bucket_id = 'project-covers' and public.is_admin())
  $p$;

  execute 'drop policy if exists torrelume_admin_task_media on storage.objects';
  execute $p$
    create policy torrelume_admin_task_media on storage.objects
      for all to authenticated
      using      (bucket_id = 'task-media' and public.is_admin())
      with check (bucket_id = 'task-media' and public.is_admin())
  $p$;
end $storage$;
