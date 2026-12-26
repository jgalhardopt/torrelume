-- ADR-0021 D2.2, D6 · docs/01-DATA-MODEL.md §9.14.10
--
-- torrelume MCP server, part 1 of 4: the task origin `mcp`.
--
--   043 task_origin 'mcp'      044 agent_receipts + internal helpers
--   045 session + read RPCs    046 write RPCs
--
-- A task an agent creates through /api/mcp says so: `origin = 'mcp'`, `source = 'agent:<slug>'`
-- (the same actor string agent_set_phase writes into projects.phase_updated_by). The existing values
-- name the channel a task came through (ui, webhook, hermes, atlas, share, seed); MCP is a new one.
--
-- Its own file on purpose: a value added to an enum cannot be used in the transaction that adds it
-- (the migration runner and the Supabase CLI run one transaction per file), and 046 inserts it.
-- `if not exists` keeps the file re-runnable like 037–042. Enum values cannot be removed, so this is
-- the one statement of 043–046 with no clean undo; an unused value is harmless.

alter type public.task_origin add value if not exists 'mcp';
