-- docs/adr/0028-correio-v2.md (amendment A3) · docs/01-DATA-MODEL.md §9.15
--
-- The name shown beside the address in From ("Alex Morgan <owner@example.com>"), one per mail account.
-- A bare address with no name is one of the small signals spam filters weigh. Null = the bare address.
-- One line, no characters that would break the header (the server also folds it to one line).
-- Column grants as 090/105: the admin session writes it; the password column stays out of reach.
--
-- Idempotent.

alter table public.mail_accounts
  add column if not exists from_name text
  check (from_name is null
         or (char_length(btrim(from_name)) between 1 and 100 and from_name !~ '[\r\n<>"]'));

comment on column public.mail_accounts.from_name is
  'ADR-0028 A3 — display name in From ("Alex Morgan"); null = the bare address. One line, no <>".';

grant insert (from_name) on public.mail_accounts to authenticated;
grant update (from_name) on public.mail_accounts to authenticated;
