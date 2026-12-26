-- docs/adr/0029-call-atlas.md (D4, D6) · docs/01-DATA-MODEL.md §9.24
--
-- "Call Atlas", part 1 of 2: the enum values the call needs. Its own file because an enum value
-- added in a transaction cannot be used in that same transaction, and the migration runner uses one
-- transaction per file (as for 043 and 085). Migration 123 uses them.
--
--   usage_meter             + 'voice'       a call's Gemini Live audio, in € (ADR-0029 D6). Never a
--                                           mandate's meter (123 adds the check).
--   usage_source            + 'atlas_call'  the one writer of voice rows: atlas_call_record_usage (123).
--   decided_via             + 'voice'       a torrelume approval the owner decided by voice in a call (D4).
--   mail_grant_decided_via  + 'voice'       Atlas's mail-window request decided by voice (D4; amends
--                                           ADR-0026 D10 + A3).
--
-- A schema contract change under ADR-0029 (docs/01 §9.14.1, §9.17). Additive: no existing value is
-- renamed or removed, and every existing row and caller is unaffected. Re-runnable.

alter type public.usage_meter add value if not exists 'voice';
alter type public.usage_source add value if not exists 'atlas_call';
alter type public.decided_via add value if not exists 'voice';
alter type public.mail_grant_decided_via add value if not exists 'voice';

comment on type public.usage_meter is
  'ADR-0021 D2b + ADR-0029 D6: api = money through the LLM gateway; subscription = Claude plan windows, never €; voice = Atlas calls (Gemini Live audio), in €, written only by atlas_call_record_usage and never a mandate''s meter.';
