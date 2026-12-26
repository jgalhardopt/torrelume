-- ADR-0024 · docs/01-DATA-MODEL.md §9.15
--
-- The Mail panel: the owner's IMAP/SMTP accounts (Gmail works with an app password). One row per account;
-- the **password never sits in this table**. It lives in Supabase Vault (`vault.secrets`, encrypted at
-- rest) under the name `mail_account:<account id>`, and the row only keeps the secret's id.
--
--   who                     mail_accounts                    password
--   anon                    nothing                          nothing
--   authenticated, admin    read; write every column but     nothing (no grant on either function;
--                           password_secret_id (RLS admin)   Vault is not exposed to them)
--   authenticated, other    nothing (RLS)                    nothing
--   service_role            the default table grants         mail_account_set_password / _password
--
-- A pointer that is not trusted: both functions and the delete trigger match the Vault secret on id
-- **and** on name `mail_account:<this row's id>`. Without that, a row whose password_secret_id named
-- another secret (the Atlas webhook secret, say) would hand that secret to server code that sends it
-- to whatever imap_host the row names. The admin cannot write the column at all (column grants
-- below); the name check covers any other writer. And a change to the host, port, TLS mode or
-- username deletes the secret (section 6), so a stored password is never sent to a new server.
--
-- Vault ships with the platform image (supabase_vault 0.3.1, owned by supabase_admin; `postgres` holds
-- EXECUTE on vault.create_secret / vault.update_secret and SELECT + DELETE on vault.secrets /
-- vault.decrypted_secrets). Migrations run as `postgres`, which cannot create the extension, so this
-- file asserts it exists instead of creating it.
--
-- Idempotent: `create table if not exists`, `create or replace function`, guarded policy and trigger.

-- 0. Vault must be there ----------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_extension where extname = 'supabase_vault') then
    raise exception 'mail_accounts: the supabase_vault extension is missing; the mail passwords need Vault (ADR-0024)';
  end if;
end
$$;

-- 1. mail_accounts ------------------------------------------------------------------------------------
create table if not exists public.mail_accounts (
  id                 uuid primary key default gen_random_uuid(),
  -- What the panel shows ("Work", "Personal").
  label              text not null check (char_length(btrim(label)) between 1 and 60),
  -- The From address. A loose shape check; the server validates properly before it sends.
  email              text not null check (char_length(email) <= 254 and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  imap_host          text not null check (imap_host ~ '^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$'),
  -- Allowlist (ADR-0024): 993 implicit TLS, 143 STARTTLS. Nothing else, so a row cannot aim at other services.
  imap_port          integer not null default 993 check (imap_port in (993, 143)),
  -- true = implicit TLS (993). false = STARTTLS **required** (143); never plaintext, never opportunistic.
  imap_tls           boolean not null default true,
  smtp_host          text not null check (smtp_host ~ '^[A-Za-z0-9]([A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$'),
  -- Allowlist (ADR-0024): 465 implicit TLS, 587 / 25 STARTTLS.
  smtp_port          integer not null default 465 check (smtp_port in (465, 587, 25)),
  -- true = implicit TLS (465). false = STARTTLS **required** (587); never plaintext, never opportunistic.
  smtp_tls           boolean not null default true,
  -- Login name, usually the address itself.
  username           text not null check (char_length(username) between 1 and 254),
  -- APPEND a copy of every sent message to the Sent folder. Off for Gmail: its SMTP files the copy
  -- itself and an APPEND would store the message twice.
  append_sent        boolean not null default true,
  -- Vault secret id (`vault.secrets.id`, name `mail_account:<id>`). Null until a password is set.
  -- Written only by mail_account_set_password (security definer); no FK across into the vault schema.
  password_secret_id uuid unique,
  -- Panel order of the accounts (and of the unified inbox's account chips).
  sort_order         integer not null default 0,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (email, imap_host)
);

comment on table public.mail_accounts is
  '(ADR-0024) — the admin''s IMAP/SMTP accounts for the Mail panel. The password is never stored here: it is a Vault secret named mail_account:<id>, set and read only through mail_account_set_password / mail_account_password (service_role).';
comment on column public.mail_accounts.imap_tls is
  'true = implicit TLS (port 993). false = STARTTLS required (port 143); the client refuses a server without STARTTLS. Never plaintext.';
comment on column public.mail_accounts.smtp_tls is
  'true = implicit TLS (port 465). false = STARTTLS required (port 587); the client refuses a server without STARTTLS. Never plaintext.';
comment on column public.mail_accounts.append_sent is
  'Append a copy of each sent message to the Sent folder over IMAP. false for Gmail, whose SMTP saves the copy itself.';
comment on column public.mail_accounts.password_secret_id is
  'Id of the Vault secret named mail_account:<id>. Written only by mail_account_set_password; not writable by authenticated.';

-- 2. updated_at ---------------------------------------------------------------------------------------
drop trigger if exists mail_accounts_set_updated_at on public.mail_accounts;
create trigger mail_accounts_set_updated_at
  before update on public.mail_accounts
  for each row execute function extensions.moddatetime(updated_at);

-- 3. RLS ----------------------------------------------------------------------------------------------
-- Same shape as every admin table since 000006, written the 088 way (InitPlan).
alter table public.mail_accounts enable row level security;

drop policy if exists admin_all on public.mail_accounts;
create policy admin_all on public.mail_accounts
  for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));

revoke all on public.mail_accounts from public, anon;
-- The admin writes every column except the secret pointer: a table-level INSERT/UPDATE grant would
-- make a column-level revoke a no-op, so take the table grant back and grant the columns.
revoke all on public.mail_accounts from authenticated; -- also TRUNCATE, TRIGGER, REFERENCES (default grants)
grant select, delete on public.mail_accounts to authenticated;
grant insert (label, email, imap_host, imap_port, imap_tls, smtp_host, smtp_port, smtp_tls, username,
              append_sent, sort_order)
  on public.mail_accounts to authenticated;
grant update (label, email, imap_host, imap_port, imap_tls, smtp_host, smtp_port, smtp_tls, username,
              append_sent, sort_order)
  on public.mail_accounts to authenticated;

-- 4. Password functions -------------------------------------------------------------------------------
create or replace function public.mail_account_set_password(p_account_id uuid, p_password text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_name      text := 'mail_account:' || p_account_id::text;
  v_secret_id uuid;
  v_found     uuid;
begin
  if p_password is null or p_password = '' or char_length(p_password) > 1024 then
    raise exception 'mail_account_set_password: the password must be 1-1024 characters' using errcode = '22023';
  end if;

  select a.password_secret_id into v_secret_id
    from public.mail_accounts a
   where a.id = p_account_id
   for update;
  if not found then
    raise exception 'mail_account_set_password: no mail account %', p_account_id using errcode = 'P0002';
  end if;

  -- Only a secret that is this account's own (id and name) is updated in place.
  if v_secret_id is not null then
    select s.id into v_found from vault.secrets s where s.id = v_secret_id and s.name = v_name;
  end if;

  if v_found is not null then
    perform vault.update_secret(v_found, p_password);
  else
    -- A leftover secret of this name (a row deleted outside the trigger) is replaced, not reused.
    delete from vault.secrets s where s.name = v_name;
    v_found := vault.create_secret(p_password, v_name, 'torrelume mail account password (ADR-0024)');
    update public.mail_accounts set password_secret_id = v_found where id = p_account_id;
  end if;
end;
$$;

comment on function public.mail_account_set_password(uuid, text) is
  '(ADR-0024) — creates or updates the Vault secret mail_account:<id> holding the account''s password and stores its id on the row. service_role only.';

create or replace function public.mail_account_password(p_account_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_password text;
begin
  select d.decrypted_secret into v_password
    from public.mail_accounts a
    join vault.decrypted_secrets d
      on d.id = a.password_secret_id
     and d.name = 'mail_account:' || a.id::text
   where a.id = p_account_id;
  return v_password;   -- null: no such account, no password set, or a pointer that is not its own
end;
$$;

comment on function public.mail_account_password(uuid) is
  '(ADR-0024) — the account''s password from Vault, or null. Matches the secret on id and on the name mail_account:<id>. service_role only; the value never leaves server code.';

-- 5. Delete cleanup -----------------------------------------------------------------------------------
create or replace function public.mail_accounts_drop_secret()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.password_secret_id is not null then
    delete from vault.secrets s
     where s.id = old.password_secret_id
       and s.name = 'mail_account:' || old.id::text;
  end if;
  return old;
end;
$$;

comment on function public.mail_accounts_drop_secret() is
  '(ADR-0024) — AFTER DELETE on mail_accounts: removes the row''s own Vault secret (id and name must match). Not executable by any API role.';

drop trigger if exists mail_accounts_drop_secret on public.mail_accounts;
create trigger mail_accounts_drop_secret
  after delete on public.mail_accounts
  for each row execute function public.mail_accounts_drop_secret();

-- 6. A changed server forgets the password ------------------------------------------------------------
-- The admin session may edit the connection columns while the Vault password stays attached. Without
-- this trigger, anyone holding that session could point imap_host/smtp_host at their own server and
-- the next connect would hand them the stored password. So any change to where or how the password is
-- sent (host, port, TLS mode, username) deletes the account's own secret and clears the pointer; the
-- app's test-connection/save flow then calls mail_account_set_password with the password typed again.
create or replace function public.mail_accounts_reset_password()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (new.imap_host, new.imap_port, new.imap_tls, new.smtp_host, new.smtp_port, new.smtp_tls, new.username)
     is distinct from
     (old.imap_host, old.imap_port, old.imap_tls, old.smtp_host, old.smtp_port, old.smtp_tls, old.username)
  then
    if old.password_secret_id is not null then
      delete from vault.secrets s
       where s.id = old.password_secret_id
         and s.name = 'mail_account:' || old.id::text;
    end if;
    new.password_secret_id := null;
  end if;
  return new;
end;
$$;

comment on function public.mail_accounts_reset_password() is
  '(ADR-0024) — BEFORE UPDATE on mail_accounts: a change to imap/smtp host, port, TLS mode or username deletes the account''s own Vault secret and clears password_secret_id, so a stored password is never sent to a new server. Not executable by any API role.';

drop trigger if exists mail_accounts_reset_password on public.mail_accounts;
create trigger mail_accounts_reset_password
  before update on public.mail_accounts
  for each row execute function public.mail_accounts_reset_password();

-- 7. Grants (Supabase's default privileges give new functions to anon/authenticated) -------------------
revoke all on function public.mail_account_set_password(uuid, text) from public, anon, authenticated, service_role;
revoke all on function public.mail_account_password(uuid) from public, anon, authenticated, service_role;
revoke all on function public.mail_accounts_drop_secret() from public, anon, authenticated, service_role;
revoke all on function public.mail_accounts_reset_password() from public, anon, authenticated, service_role;
grant execute on function public.mail_account_set_password(uuid, text) to service_role;
grant execute on function public.mail_account_password(uuid) to service_role;
