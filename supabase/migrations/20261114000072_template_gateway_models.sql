-- The API templates name their models exactly as the gateway prices and serves them (the ids of its
-- price sheet, loaded into gateway_priced_models, 070).
-- ADR-0021 D2, D7 · docs/01-DATA-MODEL.md §9.14.2
--
-- 039 seeded the templates with the app catalogue's short ids (`deepseek-flash`, `deepseek-v4-pro`,
-- `google/gemini-3.1-flash-lite`), which the gateway does not know, so mint_mandate_key (070) refused
-- every mandate made from them unchanged.
--
--   builder      deepseek/deepseek-v4-pro, deepseek/deepseek-v4-flash
--   reviewer     gemini/gemini-3.5-flash, deepseek/deepseek-v4-pro   (another model family than Claude,
--                for work made with Claude Code: ADR-0021 D7, the reviewer is never the maker)
--   coordinator  deepseek/deepseek-v4-flash
--   checker      deepseek/deepseek-v4-flash, gemini/gemini-3.5-flash-lite   (no Claude model: Claude
--                runs on the subscription meter only, migration 082)
--
-- Only a template still holding 039's default is changed: the owner edits templates on the Sentinel
-- page (039's `on conflict do nothing`), and such an edit wins. Existing mandates keep their models (a
-- mandate is never rewritten behind the owner's back). Re-runnable.
--
-- Model ids go out of date. Before the first api mandate, check that the ids in the gateway's price
-- sheet are the ones the providers really serve (`GET /models` at each provider). An id that looks
-- alike is not the same model: `deepseek-flash` in the app's catalogue is not the gateway's
-- `deepseek/deepseek-v4-flash`.

update public.mandate_templates
   set allowed_models = '{deepseek/deepseek-v4-pro,deepseek/deepseek-v4-flash}'
 where role = 'builder' and allowed_models = '{deepseek-v4-pro,deepseek-flash}';

update public.mandate_templates
   set allowed_models = '{gemini/gemini-3.5-flash,deepseek/deepseek-v4-pro}'
 where role = 'reviewer' and allowed_models = '{deepseek-v4-pro,claude-sonnet-5-5}';

update public.mandate_templates
   set allowed_models = '{deepseek/deepseek-v4-flash}'
 where role = 'coordinator' and allowed_models = '{deepseek-flash,google/gemini-3.1-flash-lite}';

-- The checker's default as 039 seeded it, or with only its DeepSeek id already in the gateway's form.
update public.mandate_templates
   set allowed_models = '{deepseek/deepseek-v4-flash,gemini/gemini-3.5-flash-lite}'
 where role = 'checker'
   and allowed_models in ('{claude-haiku-5-5,deepseek-flash}', '{claude-haiku-5-5,deepseek/deepseek-v4-flash}');
