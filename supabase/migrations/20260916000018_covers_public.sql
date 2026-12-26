-- docs/adr/0008-project-media-tags-links-archive.md · docs/01-DATA-MODEL.md §9.6
--
-- Amends 20260916000017: `project-covers` becomes public-read. `task-media` is untouched and
-- stays private.
--
-- ADR-0008 rejected a public covers bucket on the grounds that a cover can carry a client logo.
-- That reasoning still holds for *task media* (invoices, screenshots, client files), which is why
-- only one of the two buckets moves. It does not hold for covers: a cover is a 320 px decorative
-- thumbnail the owner chooses for a cloud, and the canvas paints up to thirty of them at once.
-- A signed URL expires, so every cloud would need a fresh server round trip on every load and
-- nothing could be cached by the browser or the CDN — a per-node cost for a per-node decoration.
-- The trade is deliberate and narrow: covers are low-sensitivity, everything else keeps the
-- "server decides, client never holds a key" rule (ADR-0006).
--
-- Writes stay admin-only. The policy below is `for select` only, so `torrelume_admin_project_covers`
-- (000017) remains the sole path to insert/update/delete an object in this bucket.
--
-- Guarded like 000017 so the file is a no-op on a plain Postgres (a bare test
-- database) where the storage schema does not exist.

do $covers$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'storage: schema not present; skipping project-covers visibility change';
    return;
  end if;

  update storage.buckets set public = true where id = 'project-covers';

  if to_regclass('storage.objects') is null then
    raise notice 'storage: objects table not present; skipping select policy';
    return;
  end if;

  -- Belt and braces. A public bucket is served through /storage/v1/object/public/... without a
  -- policy check, but the same object is also reachable through the authenticated download path,
  -- and a future `public = false` flip should not silently change who can read what.
  execute 'drop policy if exists torrelume_public_read_project_covers on storage.objects';
  execute $p$
    create policy torrelume_public_read_project_covers on storage.objects
      for select to anon, authenticated
      using (bucket_id = 'project-covers')
  $p$;
end $covers$;
