-- docs/adr/0028-correio-v2.md D2 · docs/01-DATA-MODEL.md §9.15
--
-- One signature per mail account. HTML, sanitised by the server with the outgoing allowlist
-- (src/lib/mail/compose-html.ts) before it is stored and again before it is sent; null = none.
-- The admin session writes it like the other connection-free columns (090's column grants: a
-- table-level grant would undo the password column's protection, so the column is granted alone).
-- Changing it does not touch the password (the reset trigger watches connection columns only).
--
-- Idempotent.

alter table public.mail_accounts
  add column if not exists signature_html text
  check (signature_html is null or char_length(signature_html) <= 20000);

comment on column public.mail_accounts.signature_html is
  'ADR-0028 D2 — the account''s signature, sanitised HTML (≤ 20 000 chars); null = no signature. Added under the message, above the quoted original.';

grant insert (signature_html) on public.mail_accounts to authenticated;
grant update (signature_html) on public.mail_accounts to authenticated;
