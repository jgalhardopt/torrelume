-- A call to a gateway key that has been STOPPED gets its own ledger outcome, `refused_paused`.
-- ADR-0021 D4 · docs/01-DATA-MODEL.md §9.14.4
--
-- Until now the ledger puller (src/lib/sentinel/ledger.ts) recorded every 401/403 from Bifrost as
-- `refused_mandate`. That mixed two different things:
--   * a model or provider the key does not allow (`model_blocked`, `provider_blocked`): the agent
--     tried something outside its mandate — a scope refusal, counted by the out-of-mandate rule;
--   * a KNOWN key that is inactive (`access_blocked` "virtual key is inactive": a pause by the owner, the
--     sentinel or "Stop everything", which the reconciler turns into is_active:false) or expired
--     (`access_blocked` "virtual key has expired"): the caller has not noticed the stop yet. That is
--     a "call after a pause", shown in the morning briefing and never a reason to alert or pause.
-- After a kill switch the second kind can be most of the refusals, and it looked like agents reaching
-- outside their mandates. From this migration on the puller writes `refused_paused` for it;
-- `refused_mandate` keeps the first kind.
--
-- A key Bifrost does not know at all (`access_not_found`) is NOT a stopped one: it may be a deleted key
-- of a revoked mandate, but just as well a probe, a stolen or a garbage key, so it stays
-- `refused_mandate` and keeps feeding the out-of-mandate / suspicious-attempt counting.
--
-- Its own file: an enum value added in a transaction cannot be used in that same transaction, and
-- the migration runner uses one transaction per file. Nothing else in the schema enumerates the
-- outcomes: record_usage (042/051) takes any `usage_outcome`, and usage_ledger has no check on it.
-- `sentinel_briefing` (052) lists the refused outcomes it counts, `refused_paused` among them. Rows
-- recorded before this migration keep `refused_mandate` (the ledger is append-only). Re-runnable.

alter type public.usage_outcome add value if not exists 'refused_paused' after 'refused_mandate';

comment on type public.usage_outcome is
  'Gateway call outcome: ok; refused_budget = 402 over the key''s € budget; refused_rate = 429 over tokens or requests per minute; refused_mandate = 401/403 for a model or provider outside the mandate, a key the gateway does not know, or no key at all; refused_paused = 403 for a known key that is stopped (inactive: paused or "Stop everything"; expired); error = anything else.';
