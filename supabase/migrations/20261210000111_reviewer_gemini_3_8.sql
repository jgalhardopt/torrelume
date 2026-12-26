-- ADR-0021 D7 · docs/01-DATA-MODEL.md §9.14.2
--
-- Google deprecated `gemini-3.5-flash`: the API now serves those calls with `gemini-3.6-flash`, and
-- the gateway's price sheet no longer carries 3.5 Flash. The reviewer template moves to
-- `gemini/gemini-3.8-flash` (same price as 3.6 Flash, Google's stable Flash when this was written),
-- which the price sheet carries.
--
-- Load the new price sheet into gateway_priced_models before this file runs on an install in use.
-- As in 072, only the template still holding the shipped default changes (an edit of the owner's on the
-- Sentinel page wins) and existing mandates keep their models. Re-runnable.

update public.mandate_templates
   set allowed_models = '{gemini/gemini-3.8-flash,deepseek/deepseek-v4-pro}'
 where role = 'reviewer' and allowed_models = '{gemini/gemini-3.5-flash,deepseek/deepseek-v4-pro}';
