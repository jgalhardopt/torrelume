-- docs/adr/0023-calendar-invites.md (D7) · docs/01-DATA-MODEL.md §9.14.1, §9.16
--
-- The in-app calendar: two mandate capabilities join the ADR-0021 D3 catalogue.
--
--   calendar.read    list the agenda (MCP calendar_list)
--   calendar.write   create, edit and cancel events (MCP calendar_create/update/cancel). An agent that
--                    holds it may cancel on its own: there is no separate cancel capability and no
--                    approval_request on cancel.
--
-- They gate mandate keys (MCP). The Agent API routes /api/agent/calendar/* take global keys by
-- scope (agent:read / agent:act), as every Agent API route does; Atlas's key holds both (D7).
--
-- Its own file, alone, on purpose (same reason as 043 and 085): a value added to an enum cannot be
-- used in the transaction that adds it, and the migration runner and the Supabase CLI run one
-- transaction per file. No template is changed and no mandate is rewritten: the owner grants the two
-- capabilities per mandate on the Sentinel page. `if not exists` keeps it re-runnable; enum values
-- cannot be removed, so there is no clean undo.

alter type public.mandate_capability add value if not exists 'calendar.read';
alter type public.mandate_capability add value if not exists 'calendar.write';
