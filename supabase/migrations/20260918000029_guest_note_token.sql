-- ADR-0011 — guest note authorship is a server-issued token, not a self-asserted name.
--
-- A share-link holder's note is editable only by the holder who wrote it. Ownership was decided by
-- `share_link_id + author_kind + author_label`, and `author_label` is whatever the caller claims
-- (`X-Author` / `X-Agent-Name` / body `author`), so any holder could name themselves after another
-- and edit or delete that holder's notes. This column stores the hash of an opaque per-visitor
-- token the note routes mint and set as an HttpOnly cookie; ownership compares the hash.
--
-- Nullable and additive: existing rows keep `null` and become editable by nobody (the safe
-- default) until they are rewritten with a token. No RLS change — guests reach this table only
-- through the service-role client, scoped in TypeScript.

alter table public.project_notes
  add column if not exists author_token_hash text;

comment on column public.project_notes.author_token_hash is
  'sha256(guest token || SHARE_TOKEN_PEPPER): proof that a share-link holder wrote the note (ADR-0011). NULL = legacy/agent row, not guest-editable.';
