import "server-only";

/**
 * ADR-0026 D3, amendment A4 — one scheduled digest run, and its cron route.
 *
 * `POST /api/cron/mail-digest` (timer `torrelume-mail-digest.timer`, every 5 minutes, `X-Cron-Secret`):
 *
 *   1. Read the setting (`app_settings.mail_digest`). Switched off, or no slot due → nothing.
 *   2. `mail_digest_begin(slot, accounts)` — the database re-checks Atlas's live mail key and that
 *      every account is allowed for Atlas, refuses a slot that already ran, and opens a headers
 *      window for this run only. Refused → the refusal is recorded there; nothing is read.
 *   3. Per account and folder: the password from Vault, one read-only header search (EXAMINE, no
 *      body section: `searchMessages`), then `mail_digest_use` records the UIDs against the run's
 *      window. A refused record (the owner closed the window, Parar tudo) drops what was read.
 *   4. `mail_digest_finish` closes the window and keeps the digest, always, in `finally`.
 *
 * **Headers only, whatever the setting says.** The deps below have a header search and nothing
 * else: there is no body reader to call. The digest is built from a whitelist (`digest.ts`).
 *
 * **Once at a time.** An in-process lock (torrelume is one Node process) plus the slot key in the
 * database (two processes, a restart). Logs and the answer are counts only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { requireWebhookSecret } from "@/lib/auth/api-keys";
import { ApiError, toApiError } from "@/lib/auth/errors";
import type { ErrorEnvelope } from "@/lib/contracts/common";
import type { Database, Json } from "@/lib/db/types";

import {
  buildDigest,
  digestWindowFrom,
  DIGEST_LIST_LIMIT,
  dueSlot,
  inWindow,
  type DigestAccountRead,
  type DigestFolderRead,
  type MailDigest,
} from "./digest";
import { MAIL_DIGEST_SETTING_KEY, parseStoredDigestSettings } from "./digest-settings";
import type { HeaderSearch } from "./imap";
import type { MailCredentials, MessageSummary } from "./types";

export type DigestRunStatus = "ok" | "partial" | "failed";

export type DigestBeginResult =
  { ok: true; runId: string; grantId: string } | { ok: false; reason: string };

/** The database side of a run: the three service-role functions of migration 116 and the setting. */
export interface DigestStore {
  settings(): Promise<unknown>;
  /** The slot of the newest digest before `slot` that was finished `ok` or `partial`; null when none. */
  lastDone(slot: Date): Promise<Date | null>;
  begin(slotAt: Date, accountIds: readonly string[]): Promise<DigestBeginResult>;
  use(
    runId: string,
    accountId: string,
    folder: string,
    uids: readonly number[],
  ): Promise<{ ok: boolean; reason?: string }>;
  finish(
    runId: string,
    status: DigestRunStatus,
    reason: string | null,
    digest: MailDigest | null,
  ): Promise<void>;
}

/**
 * What a run may touch. Note what is absent: no body fetch, no flag write, no move. The search is
 * `searchMessages` from `imap.ts` (EXAMINE, ENVELOPE/FLAGS/BODYSTRUCTURE only).
 */
export interface DigestDeps {
  store: DigestStore;
  now: () => Date;
  credentials: (accountId: string) => Promise<MailCredentials>;
  searchHeaders: (
    account: MailCredentials,
    mailbox: string,
    criteria: HeaderSearch,
    limit: number,
  ) => Promise<{ messages: MessageSummary[]; matched: number }>;
}

export interface DigestCounts {
  /** 1 when a slot was due this tick. */
  due: number;
  /** 1 when a run started (its window opened). */
  ran: number;
  /** 1 when the database refused the run (no mail key, account not allowed); 0 for already run. */
  refused: number;
  accounts: number;
  messages: number;
  failed: number;
  busy?: boolean;
}

const zero = (): DigestCounts => ({
  due: 0,
  ran: 0,
  refused: 0,
  accounts: 0,
  messages: 0,
  failed: 0,
});

/**
 * The day before the one `from` falls in, for IMAP SINCE: SINCE compares by day in the server's own
 * timezone, so one day of slack never misses a message; `inWindow` keeps the instant.
 */
function sinceDay(from: Date): Date {
  return new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate() - 1));
}

/** A refused record that means the run's window is gone (the owner closed it, Parar tudo): stop reading. */
const WINDOW_GONE = new Set(["no_open_window", "no_run"]);

export async function runMailDigest(deps: DigestDeps): Promise<DigestCounts> {
  const counts = zero();
  const now = deps.now();
  const settings = parseStoredDigestSettings(await deps.store.settings());
  const slot = dueSlot(settings, now);
  if (slot === null) return counts;
  counts.due = 1;

  const begun = await deps.store.begin(slot, settings.account_ids);
  if (!begun.ok) {
    if (begun.reason !== "already_run") counts.refused = 1;
    return counts;
  }
  counts.ran = 1;

  // A failed read of the history only costs the longer window, never the digest.
  const lastDone = await deps.store.lastDone(slot).catch(() => null);
  const windowFrom = digestWindowFrom(settings, slot, lastDone);
  const reads: DigestAccountRead[] = [];
  let finished = false;
  let windowGone = false;
  try {
    for (const accountId of settings.account_ids) {
      // The window closed under the run: no further password is loaded, no mailbox opened.
      if (windowGone) break;
      counts.accounts += 1;
      let creds: MailCredentials;
      try {
        creds = await deps.credentials(accountId);
      } catch {
        counts.failed += 1;
        reads.push({ accountId, label: "", folders: [], failed: true });
        continue;
      }
      const folders: DigestFolderRead[] = [];
      let failed = false;
      for (const folder of settings.folders) {
        if (windowGone) break;
        try {
          const found = await deps.searchHeaders(
            creds,
            folder,
            { since: sinceDay(windowFrom) },
            DIGEST_LIST_LIMIT,
          );
          const messages = found.messages.slice(0, DIGEST_LIST_LIMIT);
          // Every header fetched is recorded, in or out of the window: it was read.
          const used = await deps.store.use(
            begun.runId,
            accountId,
            folder,
            messages.map((m) => m.uid),
          );
          if (!used.ok) {
            // What was read is dropped; a closed window also ends the run.
            failed = true;
            if (WINDOW_GONE.has(used.reason ?? "")) windowGone = true;
            continue;
          }
          folders.push({ folder, messages, matched: found.matched });
          counts.messages += inWindow(messages, windowFrom).length;
        } catch {
          failed = true;
        }
      }
      if (failed) counts.failed += 1;
      reads.push({ accountId, label: creds.label, folders, failed });
    }

    const digest = buildDigest({ slotAt: slot, windowFrom, now: deps.now(), accounts: reads });
    const anyRead = reads.some((r) => r.folders.length > 0);
    const status: DigestRunStatus = counts.failed === 0 ? "ok" : anyRead ? "partial" : "failed";
    await deps.store.finish(
      begun.runId,
      status,
      status === "ok" ? null : windowGone ? "window_closed" : "read_failed",
      status === "failed" ? null : digest,
    );
    finished = true;
  } finally {
    // Whatever threw above, the run window closes now rather than at its 10-minute backstop.
    if (!finished) {
      await deps.store.finish(begun.runId, "failed", "run_failed", null).catch(() => undefined);
    }
  }
  return counts;
}

/* -------------------------------------------------------------------------- */
/* The production store                                                        */
/* -------------------------------------------------------------------------- */

type Answer = { ok?: unknown; reason?: unknown; run_id?: unknown; grant_id?: unknown };

const asAnswer = (data: unknown): Answer =>
  data !== null && typeof data === "object" ? (data as Answer) : {};

/** Over the service-role client; the functions are service_role only (migration 116). */
export function createSupabaseDigestStore(db: SupabaseClient<Database>): DigestStore {
  return {
    async settings() {
      const { data, error } = await db
        .from("app_settings")
        .select("value")
        .eq("key", MAIL_DIGEST_SETTING_KEY)
        .maybeSingle();
      if (error) throw new Error("mail digest: settings read failed");
      return data?.value ?? null;
    },
    async lastDone(slot) {
      const { data, error } = await db
        .from("mail_digests")
        .select("slot_at")
        .in("status", ["ok", "partial"])
        .lt("slot_at", slot.toISOString())
        .order("slot_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error("mail digest: history read failed");
      return data ? new Date(data.slot_at) : null;
    },
    async begin(slotAt, accountIds) {
      const { data, error } = await db.rpc("mail_digest_begin", {
        p_slot_at: slotAt.toISOString(),
        p_account_ids: [...accountIds],
      });
      if (error) throw new Error("mail digest: begin failed");
      const answer = asAnswer(data);
      if (
        answer.ok === true &&
        typeof answer.run_id === "string" &&
        typeof answer.grant_id === "string"
      ) {
        return { ok: true, runId: answer.run_id, grantId: answer.grant_id };
      }
      // Anything else is a refusal: an unknown answer never starts a read.
      return {
        ok: false,
        reason: typeof answer.reason === "string" ? answer.reason : "unexpected",
      };
    },
    async use(runId, accountId, folder, uids) {
      const { data, error } = await db.rpc("mail_digest_use", {
        p_run_id: runId,
        p_account_id: accountId,
        p_folder: folder,
        p_uids: [...uids],
      });
      if (error) return { ok: false, reason: "rpc_failed" };
      const answer = asAnswer(data);
      return answer.ok === true
        ? { ok: true }
        : { ok: false, reason: typeof answer.reason === "string" ? answer.reason : "unexpected" };
    },
    async finish(runId, status, reason, digest) {
      const { error } = await db.rpc("mail_digest_finish", {
        p_run_id: runId,
        p_status: status,
        ...(reason === null ? {} : { p_reason: reason }),
        ...(digest === null ? {} : { p_digest: digest as unknown as Json }),
      });
      if (error) throw new Error("mail digest: finish failed");
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Cron route                                                                  */
/* -------------------------------------------------------------------------- */

export interface DigestRunLock {
  running: boolean;
}
const processLock: DigestRunLock = { running: false };

export interface DigestCronOutcome {
  readonly status: number;
  readonly body: DigestCounts | ErrorEnvelope;
  readonly log: {
    route: "cron.mail-digest";
    status: number;
    error: string | null;
  } & Partial<DigestCounts>;
}

/**
 * `POST /api/cron/mail-digest`: `X-Cron-Secret`, then one run at a time (a tick that arrives
 * mid-run answers zeros with `busy`). `deps` is built after the secret check.
 */
export async function handleMailDigestCron(
  input: { cronSecret: string | undefined; deps: () => DigestDeps; lock?: DigestRunLock },
  request: Request,
): Promise<DigestCronOutcome> {
  try {
    if (!input.cronSecret) throw ApiError.internal("CRON_SECRET is not configured");
    requireWebhookSecret(request.headers.get("X-Cron-Secret"), input.cronSecret);
  } catch (error) {
    const apiError = toApiError(error);
    return {
      status: apiError.status,
      body: apiError.toEnvelope(),
      log: { route: "cron.mail-digest", status: apiError.status, error: apiError.code },
    };
  }
  const lock = input.lock ?? processLock;
  if (lock.running) {
    const counts = { ...zero(), busy: true };
    return {
      status: 200,
      body: counts,
      log: { route: "cron.mail-digest", status: 200, error: null, ...counts },
    };
  }
  lock.running = true;
  try {
    const counts = await runMailDigest(input.deps());
    return {
      status: 200,
      body: counts,
      log: { route: "cron.mail-digest", status: 200, error: null, ...counts },
    };
  } catch {
    const apiError = ApiError.internal("mail digest run failed");
    return {
      status: 500,
      body: apiError.toEnvelope(),
      log: { route: "cron.mail-digest", status: 500, error: "run_failed" },
    };
  } finally {
    lock.running = false;
  }
}
