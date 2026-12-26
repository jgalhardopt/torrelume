-- docs/adr/0028-correio-v2.md D6 — a new order of the mail rules, in one statement.
--
-- Dragging a mail rule up or down sent one UPDATE per rule, one after another: a connection lost in the
-- middle left two orders mixed, and the order decides which rule moves a message. One statement now
-- writes the whole order or nothing.
--
-- security invoker: it runs as the admin's session, under the admin_all policy of mail_rules, so anybody
-- else changes no row. Ids that do not exist are ignored. Idempotent.

create or replace function public.mail_rules_reorder(p_ids uuid[])
returns void
language sql
security invoker
set search_path = ''
as $$
  update public.mail_rules r
     set sort_order = o.position::integer - 1
    from unnest(p_ids) with ordinality as o(id, position)
   where r.id = o.id
     and r.sort_order is distinct from o.position::integer - 1;
$$;

comment on function public.mail_rules_reorder(uuid[]) is
  'Puts the mail rules in this order, in one statement. Runs under the caller''s RLS (admin only).';

revoke all on function public.mail_rules_reorder(uuid[]) from public, anon, service_role;
grant execute on function public.mail_rules_reorder(uuid[]) to authenticated;
