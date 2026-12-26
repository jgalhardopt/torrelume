-- 2026-12-26 · Claude 5.6 in the subscription templates · docs/01-DATA-MODEL.md §9.14.2
--
-- Anthropic released Claude Opus 5.6 and Claude Sonnet 5.6. The two templates that run on the
-- subscription move to them; Claude Haiku 5.5 is still the current Haiku.
--
-- As in 072 and 111, only a template still holding the shipped default changes (the owner's edit on
-- the Sentinel page wins) and existing mandates keep the models they list. On the subscription meter
-- that list is a record: it neither opens nor closes a session. Re-runnable.

update public.mandate_templates
   set allowed_models = '{claude-opus-5-6,claude-sonnet-5-6,claude-haiku-5-5}'
 where role = 'mac_sessions'
   and allowed_models = '{claude-opus-5-5,claude-sonnet-5-5,claude-haiku-5-5}';

update public.mandate_templates
   set allowed_models = '{claude-opus-5-6,claude-sonnet-5-6}'
 where role = 'ci_claude' and allowed_models = '{claude-opus-5-5,claude-sonnet-5-5}';
