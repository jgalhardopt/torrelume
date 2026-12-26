-- docs/adr/0029-call-atlas.md (D4, D5, D6) · docs/01-DATA-MODEL.md §9.24 · docs/02 §11
--
-- "Call Atlas", part 2 of 2: a live voice call with Atlas (Gemini Live) in the admin app. The
-- browser holds the audio socket; the server mints the token, runs every tool and keeps the record.
-- Uses the enum values of 20261211000122 (its own file: a new enum value is unusable in the transaction
-- that adds it).
--
-- The assistant's tools and their arguments have Portuguese names (docs/02 §11): ler_correio = read mail,
-- perguntar_ao_atlas = ask Atlas, decidir_pedido_correio = decide a mail request (permitir / recusar =
-- allow / refuse), decidir_aprovacao = decide an approval. The marker "[Atlas leu N emails … — texto não
-- guardado]" means: Atlas read N emails, text not kept.
--
--   atlas_calls ──< atlas_call_confirms           one row per read-back (the gate's one-use ids)
--   atlas_calls ──< atlas_call_handoffs           server-owned hand-offs to Hermes Atlas
--   atlas_call_confirms ──< atlas_call_handoffs   the confirm a `perguntar` hand-off spent
--   atlas_calls ──  usage_ledger                  one `voice` row per call (external_id = call id)
--
--   who               atlas_calls / _handoffs     atlas_call_confirms     functions
--   anon              nothing                     nothing                 nothing
--   authenticated     select (admin_read);        select (admin_read)     nothing (the owner calls through
--                     delete calls (admin_delete)                         the /api/atlas/call routes)
--   service_role      select, insert, update      select                  atlas_call_confirm_issue,
--                                                                         atlas_call_confirm_spend,
--                                                                         approval_voice_decide,
--                                                                         mail_grant_voice_decide,
--                                                                         atlas_call_record_usage
--
-- 1. atlas_calls: one row per call, opened by POST /api/atlas/call/token (the first mint) and closed
--    by POST /api/atlas/call/end or the sweep. `seconds` is the server's clock, `max_seconds` what
--    the call may last (min of the per-call limit and the day's minutes left), the sweep's upper
--    bound. `tools` is written by the server (one entry per /tool call), `transcript` by the
--    browser (the in-session transcripts, merged by turn number).
-- 2. atlas_call_confirms: the gate (D4). A gated tool call without a confirm id gets a read-back and
--    a one-use id, valid 60 s, bound to the exact tool + arguments; a decision also gets a one-use
--    "Confirm" tap nonce that only the call view holds. Stored as SHA-256s (the functions hash the
--    plaintext themselves, so a stored hash confirms nothing). The second call spends the id with
--    the owner's turn and the ROUTE's deterministic `affirmed` classification of it (a fixed word list,
--    any negation = no; never the model's word): outcome `ok` only when affirmed; for a decision whose
--    tap was required at issue (ATLAS_CALL_DECISIONS_REQUIRE_TAP) the consumed tap nonce alone
--    (ADR-0029 A1 (5)). Writes and hand-offs never carry a tap. A check on the table holds that
--    invariant. Why a table and not a column on atlas_calls: several read-backs can wait at once,
--    one use needs an atomic compare-and-set on its own row, and each row is the audit of one gated
--    action: the read-back, the arguments, the owner's turn, affirmed, tapped.
-- 3. atlas_call_handoffs: ler_correio and perguntar_ao_atlas run on the server, not in the browser,
--    so a hang-up or a sleeping tab does not kill them (D4). `prompt` holds the Hermes command
--    prompt a run raised (once/deny), answered by voice in the call or `deny` by the server after
--    hang-up.
-- 3b. Admin-only delete of a call (A1 (4)), audited; "Stop everything" ends open calls, stops running
--    hand-offs and refuses new calls (A1 (2)); mail read aloud is stored only as a marker (A1 (1)):
--    atlas_call_is_mail_marker / atlas_call_transcript_redacted, the two checks' whole-string rule.
-- 4. usage_ledger: `voice` carries € (the subscription-has-no-cost check now allows it), and only
--    the `atlas_call` source writes it; mandates and templates can never be on the voice meter.
-- 5. Decisions by voice are unreachable without consent, in the database: mail_grant_decide_core
--    (118) and decide_approval (034) are restated (same signatures, grants and answers; lines marked
--    `123:`) to accept `voice` only while a definer wrapper holds, in the same transaction, a confirm
--    spent `ok` for that tool and that target (atlas_call_confirm_held, transaction-local setting
--    torrelume.atlas_call_confirm, which PostgREST cannot set). The wrappers: mail_grant_voice_decide and
--    approval_voice_decide spend the confirm and decide in one transaction. Writes through the Agent
--    API and Hermes command prompts are gated by the route on the same spend result.
-- 6. Functions, all security definer, empty search_path (decide_approval keeps 034's), service_role
--    only (no change to the allowlist in supabase/hardening): atlas_call_confirm_issue,
--    atlas_call_confirm_spend, approval_voice_decide, mail_grant_voice_decide, atlas_call_record_usage; internal (nobody):
--    atlas_call_args_sha256, atlas_call_confirm_held.
--
-- Additive: nothing existing is dropped but the one usage_ledger check, re-added wider under the same
-- name. Idempotent: `if not exists`, `create or replace`, guarded constraints and policies.

-- 0. the mail marker (ADR-0029 A1 (1)) -------------------------------------------------------------------------
-- The only text that may stand for mail Atlas read aloud, in a ler_correio result or a transcript
-- turn: the WHOLE string must be the marker, one line, ≤ 1000 characters, with at most a list of
-- "Sender: «Subject»" items (sender ≤ 80, subject ≤ 120, no ; « » [ ] or line breaks), so no body
-- can follow or hide inside it. Same rule as src/lib/voice/redact.ts (isMailMarker). Used by the two
-- checks below; executable by service_role (the only writer; CHECK runs as the writer) and nobody
-- else.
create or replace function public.atlas_call_is_mail_marker(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_text is not null and char_length(p_text) <= 1000
     and p_text ~ ('^\[Atlas leu [0-9]{1,4} emails?'
                   || '( — [^;«»\[\]\r\n]{1,80}(: «[^«»\[\]\r\n]{1,120}»)?'
                   || '(; [^;«»\[\]\r\n]{1,80}(: «[^«»\[\]\r\n]{1,120}»)?)*)?'
                   || ' — texto não guardado\]$');
$$;

comment on function public.atlas_call_is_mail_marker(text) is
  '(ADR-0029 A1 (1)) — true only for a whole, one-line redaction marker "[Atlas leu N email(s)[ — Sender: «Subject»; …] — texto não guardado]" of ≤ 1000 characters. Mirrors src/lib/voice/redact.ts isMailMarker.';

-- Every transcript turn tagged with a hand-off is `redacted: true` and its text is exactly a marker.
create or replace function public.atlas_call_transcript_redacted(p_transcript jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  -- coalesce per turn: a missing key is NULL, which bool_and would skip.
  select coalesce(bool_and(coalesce(jsonb_typeof(t -> 'redacted') = 'boolean' and (t ->> 'redacted')::boolean
                                    and jsonb_typeof(t -> 'text') = 'string'
                                    and public.atlas_call_is_mail_marker(t ->> 'text'), false)), true)
    from jsonb_array_elements(case when jsonb_typeof(p_transcript) = 'array' then p_transcript
                                   else '[]'::jsonb end) t
   where jsonb_typeof(t) = 'object' and t ? 'handoff_id';
$$;

comment on function public.atlas_call_transcript_redacted(jsonb) is
  '(ADR-0029 A1 (1)) — true when every transcript turn tagged with handoff_id is redacted: true and its text is exactly a mail marker (atlas_call_is_mail_marker).';

revoke all on function public.atlas_call_is_mail_marker(text) from public, anon, authenticated, service_role;
revoke all on function public.atlas_call_transcript_redacted(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.atlas_call_is_mail_marker(text) to service_role;
grant execute on function public.atlas_call_transcript_redacted(jsonb) to service_role;

-- 1. atlas_calls ------------------------------------------------------------------------------------------
create table if not exists public.atlas_calls (
  id                   uuid primary key default gen_random_uuid(),
  started_at           timestamptz not null default now(),
  model                text not null check (model ~ '^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,119}$'),
  -- What this call may last: min(per-call limit, the day's minutes left), fixed at the first mint.
  max_seconds          integer not null check (max_seconds between 60 and 7200),
  -- The limits in force at the first mint and what was left (docs/02 §11 `limits`).
  limits               jsonb not null default '{}'::jsonb
    check (jsonb_typeof(limits) = 'object' and octet_length(limits::text) <= 2048),
  tokens_minted        smallint not null default 1 check (tokens_minted between 1 and 100),
  last_token_at        timestamptz not null default now(),
  ended_at             timestamptz,
  end_reason           text check (end_reason in ('hangup', 'call_limit', 'day_limit', 'tab_closed',
                                                  'connection_lost', 'error', 'swept', 'kill_switch')),
  seconds              integer check (seconds between 0 and 86400),
  input_tokens         bigint check (input_tokens >= 0),
  output_tokens        bigint check (output_tokens >= 0),
  cost_eur             numeric(14, 8) check (cost_eur >= 0 and cost_eur <> 'NaN'::numeric),
  -- true when the sweep wrote the upper bound (no `end` arrived).
  cost_estimated       boolean not null default false,
  transcript           jsonb not null default '[]'::jsonb
    check (jsonb_typeof(transcript) = 'array' and octet_length(transcript::text) <= 524288),
  transcript_truncated boolean not null default false,
  -- ADR-0029 A1 (1): a turn tagged with a hand-off (Atlas speaking a ler_correio result) is stored
  -- only as the exact redaction marker. The route redacts before the write (by the tool timeline,
  -- docs/02 §11.4); this is the guard.
  constraint atlas_calls_transcript_mail_redacted check (public.atlas_call_transcript_redacted(transcript)),
  tools                jsonb not null default '[]'::jsonb
    check (jsonb_typeof(tools) = 'array' and octet_length(tools::text) <= 262144),
  summary_md           text check (char_length(summary_md) between 1 and 8000),
  summary_sent_at      timestamptz,
  constraint atlas_calls_end_shape check (
    (ended_at is null) = (end_reason is null) and (ended_at is null) = (seconds is null)),
  constraint atlas_calls_ended_after check (ended_at is null or ended_at >= started_at),
  constraint atlas_calls_usage_after_end check (
    (input_tokens is null and output_tokens is null and cost_eur is null) or ended_at is not null),
  constraint atlas_calls_summary_after_end check (
    (summary_md is null and summary_sent_at is null) or ended_at is not null)
);

create index if not exists atlas_calls_started_idx on public.atlas_calls (started_at desc);
-- The sweep and the limits read the calls still open.
create index if not exists atlas_calls_open_idx on public.atlas_calls (started_at) where ended_at is null;

comment on table public.atlas_calls is
  '(ADR-0029 D5, D6) — one row per voice call with Atlas: limits, server-measured seconds, usage and €, the transcript (both directions), the tools the server ran, the summary. Admin reads; the /api/atlas/call routes write with the service role.';
comment on column public.atlas_calls.max_seconds is
  'What this call may last: min(ATLAS_CALL_MAX_MINUTES, the day''s minutes left) at the first mint. The sweep bills a call with no end at this bound.';
comment on column public.atlas_calls.tools is
  'Written by the server, one entry per /api/atlas/call/tool request: {at, tool, outcome, code?, confirm_ref?, handoff_id?}. Never the browser''s word.';
comment on column public.atlas_calls.transcript is
  'Written from the browser''s in-session transcripts: [{seq, role user|atlas, text, at, handoff_id?, redacted?}], merged by seq. ≤ 512 KB; past it transcript_truncated is set and later turns are dropped. Mail read aloud is never stored (ADR-0029 A1): the route replaces it with "[Atlas leu … — texto não guardado]" before the write; a turn tagged with a hand-off must be that marker (check).';

-- 2. atlas_call_confirms -------------------------------------------------------------------------------------
create table if not exists public.atlas_call_confirms (
  id           bigint generated always as identity primary key,
  call_id      uuid not null references public.atlas_calls (id) on delete cascade,
  confirm_hash text not null unique check (confirm_hash ~ '^[0-9a-f]{64}$'),
  tool         text not null check (tool ~ '^[a-z][a-z0-9_]{1,63}$'),
  args         jsonb not null check (jsonb_typeof(args) = 'object' and octet_length(args::text) <= 16384),
  -- sha256 of the canonical {tool, args} (jsonb text): atlas_call_args_sha256().
  args_sha256  text not null check (args_sha256 ~ '^[0-9a-f]{64}$'),
  readback     text not null check (char_length(readback) between 1 and 1000),
  -- Decisions only: the SHA-256 of a one-use nonce issued with the read-back and held by the call
  -- view (never given to the model); the browser sends it back only after the owner taps "Confirm".
  -- tap_required is fixed at issue (ATLAS_CALL_DECISIONS_REQUIRE_TAP), so a second call cannot
  -- drop it.
  ui_nonce_hash text unique check (ui_nonce_hash ~ '^[0-9a-f]{64}$'),
  tap_required boolean not null default false,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  used_at      timestamptz,
  -- superseded: voided unspent by a newer read-back of the same call (one open confirm per call).
  outcome      text check (outcome in ('ok', 'call_ended', 'confirm_expired', 'confirm_mismatch', 'no_user_turn',
                                       'not_affirmed', 'ui_nonce_invalid', 'tap_required', 'superseded',
                                       'readback_mismatch', 'stale_turn')),
  user_turn    text check (char_length(user_turn) between 1 and 2000),
  -- The route's deterministic classification of user_turn (docs/02 §11.2), never the model's.
  affirmed     boolean,
  -- The matching ui nonce came with the second call (the owner tapped "Confirm").
  ui_confirmed boolean,
  -- A spoken "yes" is bound to what was read back (ADR-0029 D4).
  -- heard: the route's classification that the model's output transcription between the confirm's
  -- delivery and its turnComplete actually said this read-back. issue_turn_seq / user_turn_seq: the
  -- relay's monotonic turn counter at the read-back and at the answer; the answer must be a later
  -- turn than the read-back and than any answer already presented in the call.
  heard          boolean,
  issue_turn_seq integer check (issue_turn_seq >= 0),
  user_turn_seq  integer check (user_turn_seq >= 0),
  constraint atlas_call_confirms_60s check (expires_at > created_at and expires_at <= created_at + interval '60 seconds'),
  constraint atlas_call_confirms_tap_has_nonce check (not tap_required or ui_nonce_hash is not null),
  -- Only decisions carry a tap (and, with it required, may skip the spoken yes): never a write or a
  -- hand-off.
  constraint atlas_call_confirms_tap_only_decisions check (
    ui_nonce_hash is null or tool in ('decidir_aprovacao', 'decidir_pedido_correio', 'decidir_comando_atlas')),
  constraint atlas_call_confirms_spent_shape check (
    (used_at is null) = (outcome is null) and (used_at is null) = (affirmed is null)
    and (used_at is null) = (ui_confirmed is null) and (used_at is null) = (heard is null)
    and (user_turn is null or used_at is not null) and (user_turn_seq is null or used_at is not null)),
  -- The invariant every write and decision relies on (ADR-0029 D4 + A1 (5)): ok means the spoken,
  -- affirmed yes; or, for a decision whose tap was required at issue, the consumed tap nonce alone.
  constraint atlas_call_confirms_ok_is_consent check (
    outcome is distinct from 'ok'
    or (case when tap_required then ui_confirmed
             else affirmed and heard and user_turn_seq is not null and issue_turn_seq is not null
                  and user_turn_seq > issue_turn_seq end))
);

create index if not exists atlas_call_confirms_call_idx on public.atlas_call_confirms (call_id, created_at);
-- One open confirm per call (ADR-0029 D4): the backstop to the per-call lock in
-- atlas_call_confirm_issue; a second unspent row for a call cannot exist.
create unique index if not exists atlas_call_confirms_one_open
  on public.atlas_call_confirms (call_id) where used_at is null;

comment on table public.atlas_call_confirms is
  '(ADR-0029 D4) — the gate''s one-use ids: one row per read-back, the SHA-256 of a confirm id bound to one call, one tool and the exact arguments, valid 60 s; for decisions also the SHA-256 of a one-use "Confirm" tap nonce. Spent by the first presentation (outcome ok or the refusal), with the text of the owner''s turn after the read-back and the route''s deterministic affirmed flag. outcome ok implies affirmed (and tapped when required). Written only by atlas_call_confirm_issue / atlas_call_confirm_spend.';

-- 3. atlas_call_handoffs ---------------------------------------------------------------------------------------
create table if not exists public.atlas_call_handoffs (
  id                uuid primary key default gen_random_uuid(),
  call_id           uuid not null references public.atlas_calls (id) on delete cascade,
  kind              text not null check (kind in ('ler_correio', 'perguntar')),
  -- The text sent to Hermes Atlas: built by the server from the arguments for ler_correio (fixed
  -- wording, no free text from the model); the owner's request, read back and confirmed, for perguntar.
  request           text not null check (char_length(request) between 1 and 8000),
  args              jsonb not null check (jsonb_typeof(args) = 'object' and octet_length(args::text) <= 16384),
  confirm_ref       bigint references public.atlas_call_confirms (id) on delete cascade,
  status            text not null default 'running'
    check (status in ('running', 'done', 'failed', 'lost', 'denied_after_hangup', 'stopped')),
  hermes_session_id text check (hermes_session_id ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  hermes_run_id     text check (hermes_run_id ~ '^[A-Za-z0-9_.:-]{1,128}$'),
  -- The latest Hermes command prompt of the run: {request_id?, command, description, raised_at,
  -- choice: once|deny|null, decided_at?, decided_by: voice|server_after_hangup}.
  prompt            jsonb check (prompt is null or (jsonb_typeof(prompt) = 'object' and octet_length(prompt::text) <= 8192)),
  result_md         text check (char_length(result_md) <= 20000),
  error             text check (error ~ '^[a-z_]{1,40}$'),
  started_at        timestamptz not null default now(),
  finished_at       timestamptz,
  delivered_at      timestamptz,
  delivered_via     text check (delivered_via in ('call', 'telegram')),
  -- "Stop everything" (status stopped): when the app sent stopAtlasRun upstream for this run.
  stop_sent_at      timestamptz,
  -- ler_correio: when the poll handed the mail text to the call (once; server clock). The route's
  -- transcript redaction window starts here (docs/02 §11.4).
  result_served_at  timestamptz,
  constraint atlas_call_handoffs_gated check (kind = 'ler_correio' or confirm_ref is not null),
  -- ADR-0029 A1 (1): what Atlas read from mail is never stored, only the route's marker (sender and
  -- subject may stay); the text spoken in the call lives in the app's memory until it is delivered.
  constraint atlas_call_handoffs_mail_redacted check (
    kind <> 'ler_correio' or result_md is null
    or public.atlas_call_is_mail_marker(result_md)),
  constraint atlas_call_handoffs_finish_shape check (
    (status = 'running') = (finished_at is null) and (finished_at is null or finished_at >= started_at)),
  constraint atlas_call_handoffs_served_shape check (
    result_served_at is null or (kind = 'ler_correio' and finished_at is not null)),
  constraint atlas_call_handoffs_delivery_shape check (
    (delivered_at is null) = (delivered_via is null) and (delivered_at is null or finished_at is not null))
);

create index if not exists atlas_call_handoffs_call_idx on public.atlas_call_handoffs (call_id, started_at);
create index if not exists atlas_call_handoffs_running_idx
  on public.atlas_call_handoffs (started_at) where status = 'running';
create index if not exists atlas_call_handoffs_undelivered_idx
  on public.atlas_call_handoffs (finished_at) where finished_at is not null and delivered_at is null;

comment on table public.atlas_call_handoffs is
  '(ADR-0029 D4) — ler_correio and perguntar_ao_atlas hand-offs to Hermes Atlas, owned by the server so they outlive the call: request, status, Hermes session and run ids, the command prompt (once/deny), the result and where it was delivered (the call, or Telegram after hang-up). The sweep marks a run left running past ATLAS_CHAT_TIMEOUT_MS as lost.';

-- RLS: admin reads all three and may delete a call (ADR-0029 A1 (4): its confirms and hand-offs go
-- with it, by cascade; an audit row is written); nobody else writes as authenticated; service_role
-- writes calls and hand-offs (it bypasses RLS), deletes nothing, and only reads the confirms
-- (written by the functions below).
alter table public.atlas_calls enable row level security;
alter table public.atlas_call_confirms enable row level security;
alter table public.atlas_call_handoffs enable row level security;

revoke all on public.atlas_calls         from public, anon, authenticated, service_role;
revoke all on public.atlas_call_confirms from public, anon, authenticated, service_role;
revoke all on public.atlas_call_handoffs from public, anon, authenticated, service_role;
revoke all on sequence public.atlas_call_confirms_id_seq from public, anon, authenticated, service_role;

grant select on public.atlas_calls, public.atlas_call_confirms, public.atlas_call_handoffs to authenticated;
grant delete on public.atlas_calls to authenticated;
grant select, insert, update on public.atlas_calls, public.atlas_call_handoffs to service_role;
grant select on public.atlas_call_confirms to service_role;

drop policy if exists admin_read on public.atlas_calls;
create policy admin_read on public.atlas_calls
  for select to authenticated using ((select public.is_admin()));
drop policy if exists admin_delete on public.atlas_calls;
create policy admin_delete on public.atlas_calls
  for delete to authenticated using ((select public.is_admin()) and ended_at is not null);  -- never an open call
drop policy if exists admin_read on public.atlas_call_confirms;
create policy admin_read on public.atlas_call_confirms
  for select to authenticated using ((select public.is_admin()));
drop policy if exists admin_read on public.atlas_call_handoffs;
create policy admin_read on public.atlas_call_handoffs
  for select to authenticated using ((select public.is_admin()));

-- A deleted call leaves one audit row (counts only, never content). The ledger row stays: spend
-- history outlives the call (usage_ledger has no foreign key to it).
create or replace function public.atlas_calls_audit_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ((case when public.is_admin() then 'owner' else 'system' end)::public.audit_actor_kind, 'atlas_call.delete',
          'atlas_call:' || old.id, 'allowed',
          jsonb_build_object('started_at', old.started_at, 'ended_at', old.ended_at, 'seconds', old.seconds,
                             'turns', jsonb_array_length(old.transcript),
                             'tools', jsonb_array_length(old.tools)));
  return old;
end;
$$;

drop trigger if exists atlas_calls_audit_delete on public.atlas_calls;
create trigger atlas_calls_audit_delete
  after delete on public.atlas_calls
  for each row execute function public.atlas_calls_audit_delete();

-- "Stop everything" reaches calls (ADR-0029 A1 (2)). Voice is stopped while a live global key of the
-- `atlas` agent is suspended: kill_switch() sets that, global_keys_resume() clears it (080). Calls do
-- not use that key; it is the switch's own, already audited, state.
create or replace function public.atlas_call_voice_stopped()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.api_keys k join public.agents a on a.id = k.agent_id
                  where a.slug = 'atlas' and k.mandate_id is null and k.revoked_at is null
                    and k.suspended_at is not null);
$$;

comment on function public.atlas_call_voice_stopped() is
  '(ADR-0029 A1) — service_role (POST /api/atlas/call/token → 503 voice_offline): true while "Stop everything" holds, i.e. a live global key of the atlas agent is suspended (kill_switch; cleared by global_keys_resume).';

-- No new call while stopped, whoever inserts it.
create or replace function public.atlas_calls_refuse_when_stopped()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if public.atlas_call_voice_stopped() then
    raise exception 'atlas_calls: voice is stopped ("Stop everything")' using errcode = '55000';
  end if;
  return new;
end;
$$;

drop trigger if exists atlas_calls_refuse_when_stopped on public.atlas_calls;
create trigger atlas_calls_refuse_when_stopped
  before insert on public.atlas_calls
  for each row execute function public.atlas_calls_refuse_when_stopped();

-- The moment Atlas's global key is suspended (inside kill_switch's transaction): every open call
-- ends (`kill_switch`; its next /tool or poll answers call_ended and the client hangs up) and every
-- running hand-off is marked `stopped`; the app then sends stopAtlasRun upstream for each and stamps
-- stop_sent_at (the "Stop everything" action right after kill_switch, and the sweep for any it missed).
create or replace function public.api_keys_stop_atlas_calls()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.mandate_id is null and new.revoked_at is null
     and exists (select 1 from public.agents a where a.id = new.agent_id and a.slug = 'atlas') then
    update public.atlas_call_handoffs
       set status = 'stopped', error = 'kill_switch', finished_at = now()
     where status = 'running';
    update public.atlas_calls
       set ended_at = now(), end_reason = 'kill_switch',
           seconds = least(greatest(floor(extract(epoch from now() - started_at))::integer, 0), max_seconds + 60)
     where ended_at is null;
  end if;
  return null;
end;
$$;

drop trigger if exists api_keys_stop_atlas_calls on public.api_keys;
create trigger api_keys_stop_atlas_calls
  after update of suspended_at on public.api_keys
  for each row when (old.suspended_at is null and new.suspended_at is not null)
  execute function public.api_keys_stop_atlas_calls();

-- 4. usage_ledger: the voice meter ------------------------------------------------------------------------------
-- 040's check, re-added wider under the same name: money on api and voice, never on subscription.
alter table public.usage_ledger drop constraint if exists usage_ledger_subscription_has_no_cost;
alter table public.usage_ledger add constraint usage_ledger_subscription_has_no_cost
  check (meter in ('api', 'voice') or cost_eur = 0);

-- A voice row comes from a call and nothing else does.
alter table public.usage_ledger drop constraint if exists usage_ledger_voice_is_atlas_call;
alter table public.usage_ledger add constraint usage_ledger_voice_is_atlas_call
  check ((meter = 'voice') = (source = 'atlas_call'));

-- Mandates and their templates stay on the two agent meters: a voice call is the owner's, not an agent's.
alter table public.mandates drop constraint if exists mandates_meter_not_voice;
alter table public.mandates add constraint mandates_meter_not_voice check (meter in ('api', 'subscription'));
alter table public.mandate_templates drop constraint if exists mandate_templates_meter_not_voice;
alter table public.mandate_templates add constraint mandate_templates_meter_not_voice
  check (meter in ('api', 'subscription'));

-- 5. the gate's helpers ---------------------------------------------------------------------------------------------
-- The canonical hash of one gated call: sha256 of the jsonb text of {"tool": …, "args": …}. jsonb
-- prints keys in a fixed order and drops insignificant whitespace, so the same tool and arguments
-- always hash the same, whatever order or spacing the caller sent them in.
create or replace function public.atlas_call_args_sha256(p_tool text, p_args jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(extensions.digest(jsonb_build_object('tool', p_tool, 'args', p_args)::text, 'sha256'), 'hex');
$$;

comment on function public.atlas_call_args_sha256(text, jsonb) is
  '(ADR-0029 D4) — sha256 (hex) of the jsonb text of {tool, args}: what a confirm id is bound to. Internal: executable by nobody.';

-- Is a confirm for this tool and this target held by the current transaction: spent in it (used_at =
-- now(), the transaction's start) with outcome ok — which the table's check ties to the spoken,
-- affirmed yes or, with the tap required, the consumed tap nonce — and named by the transaction-local
-- setting torrelume.atlas_call_confirm, which only the definer wrappers below set (PostgREST cannot: the
-- same pattern as torrelume.minting, §9.14.2). The two decision functions call it whenever they are asked
-- to record `voice`.
create or replace function public.atlas_call_confirm_held(p_tool text, p_key text, p_target text)
returns boolean
language sql
stable
set search_path = ''
as $$
  with s as (select current_setting('torrelume.atlas_call_confirm', true) as v)
  select coalesce((
    select true
      from s, public.atlas_call_confirms c
     where c.id = case when s.v ~ '^[0-9]{1,18}$' then s.v::bigint end  -- CASE: SQL does not order AND, and an unset GUC reads '' once set in the session
       and c.outcome = 'ok' and (case when c.tap_required then c.ui_confirmed else c.affirmed end)
       and c.used_at = now() and c.tool = p_tool and lower(c.args ->> p_key) = lower(p_target)), false);
$$;

comment on function public.atlas_call_confirm_held(text, text, text) is
  '(ADR-0029 D4) — true only while a definer wrapper holds, in this transaction, a confirm spent ok (affirmed, tapped when required) for this tool whose args[p_key] is this target. Guards decide_approval and mail_grant_decide_core against a `voice` decision without consent. Internal: executable by nobody.';

-- 6. mail_grant_decide_core, restated (118 + `voice`) -------------------------------------------------------------
-- 118's decision, unchanged but for the lines marked `123:`: decided_via may also be `voice`, and
-- only behind a held confirm (mail_grant_voice_decide). A later restatement keeps those lines.
create or replace function public.mail_grant_decide_core(
  p_grant_id uuid,
  p_allow    boolean,
  p_minutes  integer,
  p_scope    public.mail_grant_scope,
  p_via      public.mail_grant_decided_via
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  g         public.mail_grants%rowtype;
  v_minutes integer;
  v_scope   public.mail_grant_scope;
begin
  if p_via is null or p_via not in ('web', 'telegram_torrelume', 'voice') then  -- 123: + voice
    return jsonb_build_object('ok', false, 'reason', 'invalid_decision');
  end if;
  if p_via = 'voice'                                                                          -- 123
     and not public.atlas_call_confirm_held('decidir_pedido_correio', 'pedido_id', p_grant_id::text) then  -- 123
    return jsonb_build_object('ok', false, 'reason', 'voice_unconfirmed');                     -- 123
  end if;                                                                                     -- 123

  select * into g from public.mail_grants where id = p_grant_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if g.status <> 'pending' then
    return jsonb_build_object('ok', false, 'reason', 'not_pending', 'status', g.status);
  end if;
  if g.pending_until <= now() then
    update public.mail_grants
       set status = 'refused', closed_at = now(), closed_reason = 'pending_expired'
     where id = g.id;
    return jsonb_build_object('ok', false, 'reason', 'pending_expired');
  end if;
  if p_allow is null then
    return jsonb_build_object('ok', false, 'reason', 'invalid_decision');
  end if;

  if not p_allow then
    update public.mail_grants
       set status = 'refused', decided_via = p_via, decided_at = now(), closed_at = now(),
           closed_reason = 'refused'
     where id = g.id;
    insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
    values ('owner', 'mail.grant_decide', 'mail_grant:' || g.id, 'allowed',
            jsonb_build_object('allow', false, 'via', p_via));
    return jsonb_build_object('ok', true, 'grant_id', g.id, 'status', 'refused');
  end if;

  v_minutes := coalesce(p_minutes, g.minutes);
  v_scope := coalesce(p_scope, g.scope);
  if v_minutes not between 1 and 120 then
    return jsonb_build_object('ok', false, 'reason', 'invalid_minutes');
  end if;
  -- The requested scope or less: never content on a headers request.
  if v_scope = 'content' and g.scope = 'headers' then
    return jsonb_build_object('ok', false, 'reason', 'scope_wider_than_requested');
  end if;

  update public.mail_grants
     set status = 'open', scope = v_scope, minutes = v_minutes, decided_via = p_via, decided_at = now(),
         opened_at = now(), expires_at = now() + make_interval(mins => v_minutes)
   where id = g.id;

  insert into public.audit_log (actor_kind, action, resource, outcome, metadata)
  values ('owner', 'mail.grant_decide', 'mail_grant:' || g.id, 'allowed',
          jsonb_build_object('allow', true, 'via', p_via, 'scope', v_scope, 'minutes', v_minutes));

  return jsonb_build_object('ok', true, 'grant_id', g.id, 'status', 'open', 'scope', v_scope,
                            'expires_at', now() + make_interval(mins => v_minutes));
end;
$$;

comment on function public.mail_grant_decide_core(uuid, boolean, integer, public.mail_grant_scope, public.mail_grant_decided_via) is
  '(ADR-0026 D2, D10, A6; ADR-0029 D4) — the decision itself, for mail_grant_decide (web, the owner''s session), mail_grant_bot_decide (telegram_torrelume, a tap) and mail_grant_voice_decide (voice, a call; refused voice_unconfirmed unless that wrapper holds a confirm spent ok and affirmed for this request): pending and inside its 15 minutes, 1–120 minutes, the requested scope or less. Checks no caller: executable by nobody, only through those three.';

-- 7. decide_approval, restated (034 + the voice guard) -------------------------------------------------------------
-- 034's body, unchanged but for the lines marked `123:`: a decision recorded as `voice` exists only
-- behind a held confirm (approval_voice_decide). Same signature, grants and answers for every other
-- decided_via, so the app (`web`) and the Agent API (`atlas`, `api`) are untouched.
create or replace function public.decide_approval(
  p_approval_id uuid,
  p_decision public.approval_decision,
  p_answer_md text,
  p_decided_via public.decided_via,
  p_decided_at timestamptz,
  p_actor text,
  p_payload jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_task_id uuid;
begin
  if p_decided_via = 'voice'                                                                       -- 123
     and not public.atlas_call_confirm_held('decidir_aprovacao', 'aprovacao_id', p_approval_id::text) then  -- 123
    raise exception 'decide_approval: a voice decision needs a confirm spent and affirmed in this call (approval_voice_decide)'  -- 123
      using errcode = '42501';                                                                      -- 123
  end if;                                                                                          -- 123

  update public.approvals
     set decision = p_decision,
         answer_md = p_answer_md,
         decided_via = p_decided_via,
         decided_at = p_decided_at
   where id = p_approval_id
     and decision = 'pending'::public.approval_decision
  returning task_id into v_task_id;

  if v_task_id is null then
    return jsonb_build_object('decided', false);
  end if;

  update public.tasks
     set is_ai_blocker = false,
         status = 'todo'::public.task_status
   where id = v_task_id;

  insert into public.task_events (task_id, type, actor, payload)
  values (
    v_task_id,
    'approval.decided',
    p_actor,
    coalesce(p_payload, '{}'::jsonb) || jsonb_build_object('approval_id', p_approval_id)
  );

  return jsonb_build_object(
    'decided', true,
    'task_id', v_task_id,
    'approval_id', p_approval_id,
    'decision', p_decision::text
  );
end;
$$;

comment on function public.decide_approval(uuid, public.approval_decision, text, public.decided_via, timestamptz, text, jsonb) is
  '(ADR-0014) — atomic approval decision: approve row + unblock task + audit event in one transaction. service_role only. Since migration 123 (ADR-0029 D4), decided_via voice raises 42501 unless approval_voice_decide holds a confirm spent ok and affirmed for this approval.';

-- 8. the gate ---------------------------------------------------------------------------------------------------
-- A read-back for one gated call: stores the hash of a fresh confirm id (made by the app: 32 random
-- bytes, base64url) bound to the call, the tool and the exact arguments, valid 60 s; for a decision
-- also the hash of a "Confirm" tap nonce, and whether the tap is required
-- (ATLAS_CALL_DECISIONS_REQUIRE_TAP at issue time).
create or replace function public.atlas_call_confirm_issue(
  p_call_id      uuid,
  p_confirm_id   text,
  p_tool         text,
  p_args         jsonb,
  p_readback     text,
  p_ui_nonce     text,
  p_require_tap  boolean,
  p_turn_seq     integer
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c public.atlas_calls%rowtype;
  v_expires timestamptz := now() + interval '60 seconds';
begin
  if p_confirm_id is null or p_confirm_id !~ '^[A-Za-z0-9_-]{22,64}$'
     or p_tool is null or p_tool !~ '^[a-z][a-z0-9_]{1,63}$'
     or p_args is null or jsonb_typeof(p_args) <> 'object' or octet_length(p_args::text) > 16384
     or p_readback is null or char_length(btrim(p_readback)) not between 1 and 1000
     or (p_ui_nonce is not null and (p_ui_nonce !~ '^[A-Za-z0-9_-]{22,64}$' or p_ui_nonce = p_confirm_id
                                     or p_tool not in ('decidir_aprovacao', 'decidir_pedido_correio',
                                                       'decidir_comando_atlas')))
     or p_require_tap is null or (p_require_tap and p_ui_nonce is null)
     or (p_turn_seq is not null and p_turn_seq < 0) then
    return jsonb_build_object('ok', false, 'reason', 'invalid_request');
  end if;

  -- The call row locked: issues for one call serialise (two concurrent read-backs cannot both stay
  -- open; the partial unique index atlas_call_confirms_one_open is the backstop).
  select * into c from public.atlas_calls where id = p_call_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if c.ended_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'call_ended');
  end if;

  -- One open confirm per call (ADR-0029 D4): a new read-back voids every older unspent confirm of this
  -- call first, so one "yes" can never release two gated actions. A voided id is spent as `superseded`;
  -- presenting it later is `confirm_invalid`. A refused insert (an id issued twice) rolls this back with
  -- it (the exception block below).
  update public.atlas_call_confirms
     set used_at = now(), outcome = 'superseded', affirmed = false, ui_confirmed = false, heard = false
   where call_id = c.id and used_at is null;

  insert into public.atlas_call_confirms (call_id, confirm_hash, tool, args, args_sha256, readback,
                                          ui_nonce_hash, tap_required, expires_at, issue_turn_seq)
  values (c.id, encode(extensions.digest(p_confirm_id, 'sha256'), 'hex'), p_tool, p_args,
          public.atlas_call_args_sha256(p_tool, p_args), btrim(p_readback),
          case when p_ui_nonce is not null then encode(extensions.digest(p_ui_nonce, 'sha256'), 'hex') end,
          p_require_tap, v_expires, p_turn_seq);

  return jsonb_build_object('ok', true, 'expires_at', v_expires, 'tap_required', p_require_tap);
exception
  when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'invalid_request');
end;
$$;

comment on function public.atlas_call_confirm_issue(uuid, text, text, jsonb, text, text, boolean, integer) is
  '(ADR-0029 D4) — service_role (POST /api/atlas/call/tool, a gated call without confirm_id): stores the SHA-256 of a fresh confirm id bound to the live call, the tool and the exact arguments, valid 60 s, with its read-back, and voids (outcome superseded) every older unspent confirm of the call (one open confirm per call); for a decision also the SHA-256 of a "Confirm" tap nonce and whether the tap is required. {ok, expires_at, tap_required} or {ok:false, reason: invalid_request | not_found | call_ended}. Never returns an id, a nonce or a hash.';

-- The second call of a gated tool: spends the confirm id. Any presentation of a live, unspent id of
-- this call spends it, whatever the outcome, so a refused attempt cannot be retried with the same id
-- (the model must read back again). p_affirmed is the route's deterministic classification of
-- p_user_turn (docs/02 §11.2), never the model's. Never raises; reasons are docs/02 §11's codes, one
-- for one. outcome ok ⇒ the spoken, affirmed yes; or, for a decision whose tap was required at issue,
-- the consumed tap nonce alone (ADR-0029 A1 (5)): the table's check holds it.
create or replace function public.atlas_call_confirm_spend(
  p_call_id    uuid,
  p_confirm_id text,
  p_tool       text,
  p_args       jsonb,
  p_user_turn  text,
  p_affirmed   boolean,
  p_ui_nonce   text,
  p_heard      boolean,
  p_turn_seq   integer
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  n        public.atlas_call_confirms%rowtype;
  v_ended  timestamptz;
  v_turn   text := nullif(btrim(coalesce(p_user_turn, '')), '');
  v_ui     boolean := false;
  v_reason text;
begin
  if p_confirm_id is null or btrim(p_confirm_id) = '' then
    return jsonb_build_object('ok', false, 'reason', 'confirm_required');
  end if;
  if p_confirm_id !~ '^[A-Za-z0-9_-]{22,64}$' then
    return jsonb_build_object('ok', false, 'reason', 'confirm_invalid');
  end if;

  select * into n from public.atlas_call_confirms
   where confirm_hash = encode(extensions.digest(p_confirm_id, 'sha256'), 'hex')
   for update;
  -- Unknown, or another call's: nothing to spend, nothing to probe.
  if not found or n.call_id is distinct from p_call_id then
    return jsonb_build_object('ok', false, 'reason', 'confirm_invalid');
  end if;
  if n.used_at is not null then
    -- Voided by a newer read-back of the call (one open confirm per call): not this read-back's.
    if n.outcome = 'superseded' then
      return jsonb_build_object('ok', false, 'reason', 'confirm_invalid', 'confirm_ref', n.id);
    end if;
    return jsonb_build_object('ok', false, 'reason', 'confirm_used', 'confirm_ref', n.id);
  end if;

  v_ui := p_ui_nonce is not null and n.ui_nonce_hash is not null
          and n.ui_nonce_hash = encode(extensions.digest(p_ui_nonce, 'sha256'), 'hex');

  select ended_at into v_ended from public.atlas_calls where id = n.call_id;
  if v_ended is not null then
    v_reason := 'call_ended';
  elsif n.expires_at <= now() then
    v_reason := 'confirm_expired';
  elsif p_tool is distinct from n.tool or p_args is null or jsonb_typeof(p_args) <> 'object'
        or public.atlas_call_args_sha256(p_tool, p_args) <> n.args_sha256 then
    v_reason := 'confirm_mismatch';
  elsif p_ui_nonce is not null and not v_ui then
    v_reason := 'ui_nonce_invalid';
  elsif n.tap_required then
    -- A decision with the tap required (A1 (5)): the consumed nonce alone decides; no spoken yes.
    if not v_ui then
      v_reason := 'tap_required';
    end if;
  elsif p_heard is not true then
    -- The model did not say this read-back (its own output transcription, classified by the route).
    v_reason := 'readback_mismatch';
  elsif p_turn_seq is null or n.issue_turn_seq is null or p_turn_seq <= n.issue_turn_seq
        or p_turn_seq <= coalesce((select max(o.user_turn_seq) from public.atlas_call_confirms o
                                    where o.call_id = n.call_id and o.used_at is not null), -1) then
    -- Not a turn of the owner's after this read-back (or one already presented in this call).
    v_reason := 'stale_turn';
  elsif v_turn is null then
    v_reason := 'no_user_turn';
  elsif p_affirmed is not true then
    v_reason := 'not_affirmed';
  end if;

  update public.atlas_call_confirms
     set used_at = now(), outcome = coalesce(v_reason, 'ok'), user_turn = left(v_turn, 2000),
         affirmed = coalesce(p_affirmed, false), ui_confirmed = v_ui, heard = coalesce(p_heard, false),
         user_turn_seq = case when p_turn_seq >= 0 then p_turn_seq end
   where id = n.id;

  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason, 'confirm_ref', n.id);
  end if;
  return jsonb_build_object('ok', true, 'confirm_ref', n.id, 'tool', n.tool, 'ui_confirmed', v_ui);
end;
$$;

comment on function public.atlas_call_confirm_spend(uuid, text, text, jsonb, text, boolean, text, boolean, integer) is
  '(ADR-0029 D4) — service_role (POST /api/atlas/call/tool, the second call of a gated tool): spends the confirm id with the text of the owner''s turn after the read-back, the route''s deterministic affirmed flag and, for a decision, the "Confirm" tap nonce. {ok, confirm_ref, tool, ui_confirmed} or {ok:false, reason: confirm_required | confirm_invalid | confirm_used | call_ended | confirm_expired | confirm_mismatch | no_user_turn | not_affirmed | ui_nonce_invalid | tap_required | readback_mismatch | stale_turn, confirm_ref?}. The first presentation of a live id of this call spends it, whatever the outcome.';

-- A mail-window request decided by voice: spends the confirm of tool `decidir_pedido_correio` and
-- decides through the core with decided_via `voice`, in one transaction, so no voice decision exists
-- without a confirm spent ok and affirmed. Arguments (docs/02 §11): {pedido_id: uuid, decisao:
-- permitir|recusar, minutos?: 1–120, ambito?: headers|content}; they are read from the very jsonb the
-- confirm was bound to.
create or replace function public.mail_grant_voice_decide(
  p_call_id    uuid,
  p_confirm_id text,
  p_args       jsonb,
  p_user_turn  text,
  p_affirmed   boolean,
  p_ui_nonce   text,
  p_heard      boolean,
  p_turn_seq   integer
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_spend   jsonb;
  v_grant   uuid;
  v_allow   boolean;
  v_minutes integer;
  v_scope   public.mail_grant_scope;
  v_out     jsonb;
begin
  v_spend := public.atlas_call_confirm_spend(p_call_id, p_confirm_id, 'decidir_pedido_correio', p_args,
                                             p_user_turn, p_affirmed, p_ui_nonce, p_heard, p_turn_seq);
  if not (v_spend ->> 'ok')::boolean then
    insert into public.audit_log (actor_kind, action, resource, outcome, reason, metadata)
    values ('owner', 'mail.grant_decide', 'mail_grants', 'refused', v_spend ->> 'reason',
            jsonb_build_object('via', 'voice', 'call_id', p_call_id));
    return v_spend || jsonb_build_object('call_id', p_call_id);
  end if;

  -- The arguments were checked by the route before the read-back; checked again here, after the
  -- spend (a malformed value is refused, and the confirm stays spent).
  begin
    v_grant := (p_args ->> 'pedido_id')::uuid;
    v_allow := case p_args ->> 'decisao' when 'permitir' then true when 'recusar' then false end;
    v_minutes := case when p_args ? 'minutos' and jsonb_typeof(p_args -> 'minutos') = 'number'
                      then (p_args ->> 'minutos')::numeric::integer
                      when p_args ? 'minutos' then -1 end;
    v_scope := (p_args ->> 'ambito')::public.mail_grant_scope;
  exception when others then
    v_grant := null;
  end;
  if v_grant is null or v_allow is null or (v_minutes is not null and v_minutes not between 1 and 120)
     or (not v_allow and (v_minutes is not null or v_scope is not null)) then
    return jsonb_build_object('ok', false, 'reason', 'args_invalid', 'call_id', p_call_id,
                              'confirm_ref', (v_spend ->> 'confirm_ref')::bigint);
  end if;

  perform set_config('torrelume.atlas_call_confirm', v_spend ->> 'confirm_ref', true);
  v_out := public.mail_grant_decide_core(v_grant, v_allow, v_minutes, v_scope, 'voice');
  perform set_config('torrelume.atlas_call_confirm', '', true);
  return v_out || jsonb_build_object('grant_id', v_grant, 'call_id', p_call_id,
                                     'confirm_ref', (v_spend ->> 'confirm_ref')::bigint);
end;
$$;

comment on function public.mail_grant_voice_decide(uuid, text, jsonb, text, boolean, text, boolean, integer) is
  '(ADR-0029 D4, amends ADR-0026 D10 + A3) — service_role (POST /api/atlas/call/tool, decidir_pedido_correio with confirm_id): spends the confirm (refusals audited as mail.grant_decide refused, via voice) and, only on ok (the affirmed spoken yes, or the tap alone when required), decides through mail_grant_decide_core with decided_via voice, in one transaction. Answers the core''s jsonb plus grant_id, call_id, confirm_ref; or a spend refusal; or args_invalid.';

-- A torrelume approval decided by voice: spends the confirm of tool `decidir_aprovacao` and decides
-- through decide_approval with decided_via `voice`, as the owner (actor admin, as the app), in one
-- transaction. Arguments: {aprovacao_id: uuid, decisao: approved|rejected|answered, resposta?:
-- 1–4000 (required with answered)}. The call id, the confirm and the user turn go to the
-- approval.decided event's payload. The route resumes the Hermes card afterwards, as the app does.
create or replace function public.approval_voice_decide(
  p_call_id    uuid,
  p_confirm_id text,
  p_args       jsonb,
  p_user_turn  text,
  p_affirmed   boolean,
  p_ui_nonce   text,
  p_heard      boolean,
  p_turn_seq   integer
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_spend    jsonb;
  v_approval uuid;
  v_decision public.approval_decision;
  v_answer   text;
  v_out      jsonb;
begin
  v_spend := public.atlas_call_confirm_spend(p_call_id, p_confirm_id, 'decidir_aprovacao', p_args,
                                             p_user_turn, p_affirmed, p_ui_nonce, p_heard, p_turn_seq);
  if not (v_spend ->> 'ok')::boolean then
    return v_spend || jsonb_build_object('call_id', p_call_id);
  end if;

  begin
    v_approval := (p_args ->> 'aprovacao_id')::uuid;
    v_decision := case when p_args ->> 'decisao' in ('approved', 'rejected', 'answered')
                       then (p_args ->> 'decisao')::public.approval_decision end;
    v_answer := nullif(btrim(coalesce(p_args ->> 'resposta', '')), '');
  exception when others then
    v_approval := null;
  end;
  if v_approval is null or v_decision is null or char_length(v_answer) > 4000
     or (v_decision = 'answered' and v_answer is null) then
    return jsonb_build_object('ok', false, 'reason', 'args_invalid', 'call_id', p_call_id,
                              'confirm_ref', (v_spend ->> 'confirm_ref')::bigint);
  end if;

  perform set_config('torrelume.atlas_call_confirm', v_spend ->> 'confirm_ref', true);
  v_out := public.decide_approval(
    v_approval, v_decision, v_answer, 'voice', now(), 'admin',
    jsonb_build_object('via', 'voice', 'call_id', p_call_id,
                       'confirm_ref', (v_spend ->> 'confirm_ref')::bigint,
                       'user_turn', left(btrim(p_user_turn), 2000), 'decision', v_decision,
                       'has_answer', v_answer is not null));
  perform set_config('torrelume.atlas_call_confirm', '', true);
  return v_out || jsonb_build_object('ok', true, 'call_id', p_call_id,
                                     'confirm_ref', (v_spend ->> 'confirm_ref')::bigint);
end;
$$;

comment on function public.approval_voice_decide(uuid, text, jsonb, text, boolean, text, boolean, integer) is
  '(ADR-0029 D4) — service_role (POST /api/atlas/call/tool, decidir_aprovacao with confirm_id): spends the confirm and, only on ok (the affirmed spoken yes, or the tap alone when required), decides through decide_approval with decided_via voice, actor admin, payload {via voice, call_id, confirm_ref, user_turn, decision, has_answer}, in one transaction. Answers decide_approval''s jsonb ({decided, …}; decided false = already decided) plus ok, call_id, confirm_ref; or a spend refusal; or args_invalid.';

-- The call's one `voice` ledger row, from the ended call's own usage. Idempotent: external_id is the
-- call id, so `end` and the sweep can both ask and only one row is written.
create or replace function public.atlas_call_record_usage(p_call_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  c      public.atlas_calls%rowtype;
  v_id   bigint;
begin
  select * into c from public.atlas_calls where id = p_call_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if c.ended_at is null then
    return jsonb_build_object('ok', false, 'reason', 'not_ended');
  end if;
  if c.cost_eur is null then
    return jsonb_build_object('ok', false, 'reason', 'no_usage');
  end if;

  insert into public.usage_ledger (occurred_at, agent_id, meter, provider, model, input_tokens,
                                   output_tokens, cost_eur, outcome, source, external_id)
  values (c.started_at, (select a.id from public.agents a where a.slug = 'atlas'), 'voice', 'gemini',
          c.model, coalesce(c.input_tokens, 0), coalesce(c.output_tokens, 0), c.cost_eur, 'ok',
          'atlas_call', c.id::text)
  on conflict (source, external_id) where external_id is not null do nothing
  returning id into v_id;

  if v_id is null then
    select u.id into v_id from public.usage_ledger u
     where u.source = 'atlas_call' and u.external_id = c.id::text;
    return jsonb_build_object('ok', true, 'ledger_id', v_id, 'duplicate', true);
  end if;
  return jsonb_build_object('ok', true, 'ledger_id', v_id, 'duplicate', false);
end;
$$;

comment on function public.atlas_call_record_usage(uuid) is
  '(ADR-0029 D6) — service_role (POST /api/atlas/call/end and the sweep): writes the ended call''s one usage_ledger row (meter voice, source atlas_call, provider gemini, the call''s model, tokens and €, agent atlas, no mandate, occurred_at = started_at, external_id = call id). {ok, ledger_id, duplicate} or {ok:false, reason: not_found | not_ended | no_usage}.';

-- 9. grants --------------------------------------------------------------------------------------------------------
revoke all on function public.atlas_call_args_sha256(text, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.atlas_call_confirm_held(text, text, text) from public, anon, authenticated, service_role;
revoke all on function public.atlas_call_confirm_issue(uuid, text, text, jsonb, text, text, boolean, integer) from public, anon, authenticated, service_role;
revoke all on function public.atlas_call_confirm_spend(uuid, text, text, jsonb, text, boolean, text, boolean, integer) from public, anon, authenticated, service_role;
revoke all on function public.mail_grant_voice_decide(uuid, text, jsonb, text, boolean, text, boolean, integer) from public, anon, authenticated, service_role;
revoke all on function public.approval_voice_decide(uuid, text, jsonb, text, boolean, text, boolean, integer) from public, anon, authenticated, service_role;
revoke all on function public.atlas_call_record_usage(uuid) from public, anon, authenticated, service_role;
grant execute on function public.atlas_call_confirm_issue(uuid, text, text, jsonb, text, text, boolean, integer) to service_role;
grant execute on function public.atlas_call_confirm_spend(uuid, text, text, jsonb, text, boolean, text, boolean, integer) to service_role;
grant execute on function public.mail_grant_voice_decide(uuid, text, jsonb, text, boolean, text, boolean, integer) to service_role;
grant execute on function public.approval_voice_decide(uuid, text, jsonb, text, boolean, text, boolean, integer) to service_role;
grant execute on function public.atlas_call_record_usage(uuid) to service_role;
revoke all on function public.atlas_call_voice_stopped() from public, anon, authenticated, service_role;
grant execute on function public.atlas_call_voice_stopped() to service_role;
revoke all on function public.atlas_calls_audit_delete() from public, anon, authenticated, service_role;
revoke all on function public.atlas_calls_refuse_when_stopped() from public, anon, authenticated, service_role;
revoke all on function public.api_keys_stop_atlas_calls() from public, anon, authenticated, service_role;

-- 118's grants on the core and 034's on decide_approval still hold (create or replace keeps them);
-- restated.
revoke all on function public.mail_grant_decide_core(uuid, boolean, integer, public.mail_grant_scope, public.mail_grant_decided_via)
  from public, anon, authenticated, service_role;
revoke all on function public.decide_approval(uuid, public.approval_decision, text, public.decided_via, timestamptz, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.decide_approval(uuid, public.approval_decision, text, public.decided_via, timestamptz, text, jsonb)
  to service_role;
