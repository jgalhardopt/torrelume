-- docs/adr/0027-contacts-and-conversations.md (A4) · docs/01-DATA-MODEL.md §9.18 addendum
--
-- A call transcript the owner chose to keep (a box to tick on "Paste transcript"). By default
-- torrelume keeps only the brief summary of the call; the transcript is kept only when the owner ticks
-- the box, and then here, one row per conversation:
--
--   interactions ──< interaction_transcripts      (cascade: deleting the call deletes its transcript)
--
-- Why a table of its own and not a project note or an attachment: project notes are read by guests
-- with a `can_notes` share link, by agents (Agent API, MCP `project_get`) and by search, and a
-- transcript is third parties' words. Why not a column on `interactions`: `interactions` is in the
-- `supabase_realtime` publication (migration 112) and read by Atlas's routes; a long text there
-- would travel with every change and every read. Here it is read by the owner's session only, on demand.
--
-- Access: admin only, the house shape. Not published to Realtime. No function. Idempotent.

create table if not exists public.interaction_transcripts (
  interaction_id uuid primary key references public.interactions(id) on delete cascade,
  body_md        text not null check (char_length(body_md) between 1 and 100000),
  created_at     timestamptz not null default now()
);

comment on table public.interaction_transcripts is
  '(ADR-0027 A4) — a call transcript the owner chose to keep, one per conversation. Admin-only RLS; never read by the Agent API, MCP, share links or Realtime.';

alter table public.interaction_transcripts enable row level security;
revoke all on public.interaction_transcripts from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.interaction_transcripts to authenticated, service_role;
drop policy if exists admin_all on public.interaction_transcripts;
create policy admin_all on public.interaction_transcripts
  for all to authenticated
  using ((select public.is_admin()))
  with check ((select public.is_admin()));
