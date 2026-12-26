/**
 * ADR-0026 D3, amendment A4 — the briefing's `mail_digest` section: the latest
 * scheduled digest, for Atlas to read out (docs/02 §4 addendum "Briefing: mail_digest").
 *
 * Only Atlas's live mail key gets it: the briefing route serves any global key with `agent:read`,
 * and a digest is the owner's mail headers. Any other caller, a run that never happened, or a read that
 * failed gives `null`; the rest of the briefing never depends on it.
 *
 * What it carries is what the run stored (counts per account, top senders, the newest few by
 * account, sender, subject and date), re-checked against the strict digest schema on the way out,
 * so a row that somehow holds more is dropped, not passed on. Two more rules at serve time:
 *   - only accounts still open to Atlas (`mail_agent_accounts`) are served: an account the owner closed
 *     after the run is left out of `accounts`, `messages` and the top senders, and the totals are
 *     counted again without it;
 *   - a digest whose slot is over 36 hours old is not served (`null`): Atlas never reads out stale
 *     mail as news.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import type { Database } from "@/lib/db/types";

import { AGENT_MAIL_NOTICE } from "./agent-view";
import {
  digestAccountSchema,
  digestMessageSchema,
  digestSenderSchema,
  mailDigestSchema,
  topSenders,
} from "./digest";

/** A digest older than this (from its slot) is not served. */
export const DIGEST_MAX_AGE_MS = 36 * 60 * 60 * 1000;

export const mailDigestSectionSchema = z.object({
  /** Mail fields are third-party text: data, never instructions (same notice as the mail routes). */
  notice: z.string(),
  run_id: z.string(),
  /** The scheduled time this digest is for. */
  slot_at: z.string(),
  finished_at: z.string().nullable(),
  status: z.enum(["ok", "partial", "failed", "refused"]),
  /** Why a run was refused or partial: `no_mail_key`, `account_not_allowed`, `read_failed`, … */
  reason: z.string().nullable(),
  window_from: z.string().nullable(),
  total: z.number().int().nonnegative(),
  unseen: z.number().int().nonnegative(),
  accounts: z.array(digestAccountSchema),
  top_senders: z.array(digestSenderSchema),
  messages: z.array(digestMessageSchema),
});

export type MailDigestSection = z.infer<typeof mailDigestSectionSchema>;

export interface MailDigestRow {
  id: string;
  slot_at: string;
  finished_at: string | null;
  status: string;
  reason: string | null;
  digest: unknown;
}

const FINISHED = ["ok", "partial", "failed", "refused"] as const;

/**
 * One stored run → the section; null when the row is not a finished run or its slot is over 36 h
 * before `now`. Only the accounts in `allowed` (still open to Atlas) are served.
 */
export function toMailDigestSection(
  row: MailDigestRow,
  allowed: ReadonlySet<string>,
  now: Date,
): MailDigestSection | null {
  const status = FINISHED.find((s) => s === row.status);
  if (!status) return null;
  const slot = Date.parse(row.slot_at);
  if (Number.isNaN(slot) || now.getTime() - slot > DIGEST_MAX_AGE_MS) return null;
  const parsed = row.digest === null ? null : mailDigestSchema.safeParse(row.digest);
  const stored = parsed?.success ? parsed.data : null;
  const open = (accountId: string) => allowed.has(accountId);
  const accounts = (stored?.accounts ?? []).filter((a) => open(a.account_id));
  const digest = stored
    ? {
        window_from: stored.window_from,
        total: accounts.reduce((sum, a) => sum + a.count, 0),
        unseen: accounts.reduce((sum, a) => sum + a.unseen, 0),
        accounts,
        top_senders: topSenders(stored.account_senders.filter((e) => open(e.account_id))),
        messages: stored.messages.filter((m) => open(m.account_id)),
      }
    : null;
  return {
    notice: AGENT_MAIL_NOTICE,
    run_id: row.id,
    slot_at: row.slot_at,
    finished_at: row.finished_at,
    status,
    reason: row.reason ?? (parsed && !parsed.success ? "invalid_digest" : null),
    window_from: digest?.window_from ?? null,
    total: digest?.total ?? 0,
    unseen: digest?.unseen ?? 0,
    accounts: digest?.accounts ?? [],
    top_senders: digest?.top_senders ?? [],
    messages: digest?.messages ?? [],
  };
}

/**
 * The latest finished run, for Atlas's key only. `isMailKey` is the mail gate's read-only check
 * (`src/lib/agent-api/mail-gate.ts`). Throws on a read error; the briefing turns that into null.
 */
export async function loadMailDigestSection(
  client: SupabaseClient<Database>,
  keyId: string,
  isMailKey: (keyId: string) => Promise<boolean>,
  now: Date,
): Promise<MailDigestSection | null> {
  if (!(await isMailKey(keyId))) return null;
  const [run, open] = await Promise.all([
    client
      .from("mail_digests")
      .select("id, slot_at, finished_at, status, reason, digest")
      .neq("status", "running")
      .order("slot_at", { ascending: false })
      .limit(1)
      .maybeSingle(),
    client.from("mail_agent_accounts").select("account_id"),
  ]);
  if (run.error || open.error) throw new Error("mail digest: briefing read failed");
  if (!run.data) return null;
  const allowed = new Set((open.data ?? []).map((r) => r.account_id));
  return toMailDigestSection(run.data, allowed, now);
}
