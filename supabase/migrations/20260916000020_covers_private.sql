-- docs/adr/0008-project-media-tags-links-archive.md · docs/01-DATA-MODEL.md §9.6
--
-- Reverts 20260916000018: `project-covers` goes back to `public = false`, the state
-- 20260916000017 created it in. `task-media` was never touched by 000018 and is untouched here.
--
-- Why the reversal: a cover is chosen by the owner, but it is not guaranteed to be harmless.
-- It can carry a client logo, an unannounced product, a screenshot of a private dashboard — and
-- a public bucket URL is an unauthenticated, unrevokable, crawlable link that outlives whatever
-- decision put it there. 000018 traded that away for browser/CDN caching of thirty 320 px
-- thumbnails; the caching is not worth the exposure.
--
-- What replaces it: the canvas snapshot loader (`src/lib/data/loaders.ts`) batch-signs every
-- `projects.cover_thumb_path` with the service role in **one** `createSignedUrls` call per page
-- load and hands the URLs down with the snapshot. That is one extra storage round trip per
-- render, not one per cloud, which is what made the per-node cost argument in 000018 moot.
-- Everything is back on the ADR-0006 rule: server decides, the client never holds a key.
--
-- Writes were always admin-only (`torrelume_admin_project_covers`, 000017) and stay that way.
--
-- Idempotent: the `update` is a no-op when the bucket is already private, and `drop policy if
-- exists` tolerates a database where 000018 never ran. Guarded like 000017/000018 so the file is
-- a no-op on a plain Postgres (a bare test database) with no storage schema.

do $covers$
begin
  if to_regclass('storage.buckets') is null then
    raise notice 'storage: schema not present; skipping project-covers visibility change';
    return;
  end if;

  update storage.buckets set public = false where id = 'project-covers';

  if to_regclass('storage.objects') is null then
    raise notice 'storage: objects table not present; skipping select policy drop';
    return;
  end if;

  -- The `for select to anon, authenticated` policy 000018 added. Dropping it is what actually
  -- closes the authenticated download path; flipping the bucket flag alone only closes
  -- /storage/v1/object/public/... `torrelume_admin_project_covers` (000017) remains, so the admin
  -- session still reads and writes, and service-role signing bypasses RLS entirely.
  execute 'drop policy if exists torrelume_public_read_project_covers on storage.objects';
end $covers$;
