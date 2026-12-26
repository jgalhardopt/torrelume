-- docs/adr/0027-contacts-and-conversations.md D7 · docs/01-DATA-MODEL.md §9.14
--
-- A proposal not yet won is a project phase, not a separate deal pipeline: `proposal` sits between
-- `discovery` and `build`. Phases already keep their history (project_phase_history), show as the chip
-- on the canvas card, and agents move them through agent_set_phase, so nothing else changes.
--
-- Alone in its file: a new enum value cannot be used in the transaction that adds it. An enum value
-- cannot be dropped either; rolling back means leaving it unused. Idempotent.

alter type public.project_phase add value if not exists 'proposal' before 'build';
