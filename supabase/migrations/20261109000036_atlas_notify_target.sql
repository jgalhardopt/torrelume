-- ADR-0020 — the Atlas monitor target becomes configurable.
--
-- 000009 hard-codes one address, https://app.example.com/api/jarvis/monitor. An install whose app
-- lives elsewhere needs another, so the target now comes from an optional Vault secret
-- `torrelume_monitor_url`. Without it the default address is used, so this migration changes nothing
-- where the secret is not set. (20261226000101 later removes the default.)
--
-- Same name, signature, security definer, search_path and grants as 000009/000011 (create or
-- replace keeps the existing grants). Still never fails the write that triggered it.

create or replace function public.atlas_notify(payload jsonb)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  secret text;
  target text;
begin
  -- Guard: no vault secret (or no vault at all) => stay quiet, never fail the write.
  begin
    select decrypted_secret into secret
      from vault.decrypted_secrets
     where name = 'torrelume_webhook_secret';
  exception when others then
    secret := null;
  end;

  if secret is null then
    raise notice 'atlas_notify: torrelume_webhook_secret not set; skipping % delivery', payload->>'type';
    return;
  end if;

  -- Optional override of the monitor address. Unset => the default address.
  begin
    select nullif(btrim(decrypted_secret), '') into target
      from vault.decrypted_secrets
     where name = 'torrelume_monitor_url';
  exception when others then
    target := null;
  end;
  target := coalesce(target, 'https://app.example.com/api/jarvis/monitor');

  -- Never let a failed notification roll back the write that triggered it.
  begin
    perform net.http_post(
      url     := target,
      headers := jsonb_build_object('Content-Type','application/json','X-Torrelume-Secret', secret),
      body    := payload,
      timeout_milliseconds := 5000
    );
  exception when others then
    raise warning 'atlas_notify failed for payload %: %', payload, sqlerrm;
  end;
end;
$$;
comment on function public.atlas_notify(jsonb) is
  'Shared pg_net POST to the Atlas monitor route. Reads torrelume_webhook_secret (required) and torrelume_monitor_url (optional, default https://app.example.com/api/jarvis/monitor) from Vault; no-ops (raise notice) without the secret. Used by both the insert and escalate-on-update tasks triggers.';

revoke all on function public.atlas_notify(jsonb) from public;
revoke all on function public.atlas_notify(jsonb) from anon, authenticated;
