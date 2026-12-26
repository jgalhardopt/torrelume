import "server-only";

/**
 * ADR-0028 D6 — Correio rules, run by torrelume for the owner: when Correio opens and every
 * 5 minutes from `torrelume-mail-rules.timer` on the server (`POST /api/cron/mail-rules`).
 *
 * Each INBOX message is looked at once: `mail_rule_cursors` keeps the INBOX UIDVALIDITY and the last
 * UID per account (`scanInbox`). A first scan, or a changed UIDVALIDITY, starts at the newest UID:
 * old mail is never re-filtered by a timer (the owner can "aplicar às existentes" by hand).
 *
 * Rules run in their order. A message collects every matching rule's tag, project link and "marcar
 * como lida"; the first matching move wins and ends the rules for that message. Tags and project
 * links are written in torrelume (`mail_message_tags`; the ADR-0027 email interaction; headers
 * only); reading and moving happen on the server (the owner's answer 2).
 * Nothing is forwarded, replied to or deleted. Runs are serialised in the process (the timer and
 * the panel share it), and only counts are logged — never an address or a subject.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { requireWebhookSecret } from "@/lib/auth/api-keys";
import { matchContacts, ownAddresses, writeEmailLink } from "@/lib/crm/email-link";
import { counterpartAddresses, emailDirection, normaliseMessageId } from "@/lib/crm/links";
import { ApiError, toApiError } from "@/lib/auth/errors";
import type { ErrorEnvelope } from "@/lib/contracts/common";
import type { Database, Tables } from "@/lib/db/types";

import { loadAllMailCredentials } from "./accounts";
import { applyInboxActions, scanInbox } from "./imap";
import type { MailCredentials, MessageSummary } from "./types";

export type MailRule = Tables<"mail_rules">;
type Db = SupabaseClient<Database>;

export type RulesCounts = {
  accounts: number;
  messages: number;
  tagged: number;
  /** Emails newly linked to a project ("ligar ao projeto"). */
  linked: number;
  read: number;
  moved: number;
  failed: number;
};

const zero = (): RulesCounts => ({
  accounts: 0,
  messages: 0,
  tagged: 0,
  linked: 0,
  read: 0,
  moved: 0,
  failed: 0,
});

const lower = (s: string | null | undefined) => (s ?? "").toLowerCase();

/** Titles that end in a dot; a rule for one of them alone is about names. */
const TITLE = /^(?:dr|dra|sr|sra|srta|eng|enga|prof|profa|arq|exmo|exma|mr|mrs|ms|st)\.$/;

/**
 * "invoices@" and "Bank <invoices@bank.example>" name an address, "bank.example" and "bank." a
 * domain; "Dr. Silva" and "Dr." a person.
 */
const meansAddress = (needle: string): boolean =>
  needle.includes("@") || (!/\s/.test(needle) && needle.includes(".") && !TITLE.test(needle));

/**
 * A condition that looks like an address or a domain is compared with the addresses only: the
 * display name is the sender's own text, and `"invoices@bank.example" <someone@elsewhere.example>`
 * must not get the trusted tag. Anything else may match the name too.
 */
function peopleMatch(list: MessageSummary["from"], condition: string): boolean {
  const needle = lower(condition).trim();
  const addressOnly = meansAddress(needle);
  return list.some(
    (a) => lower(a.address).includes(needle) || (!addressOnly && lower(a.name).includes(needle)),
  );
}

/** Whether `rule` matches `m`: every condition ("all") or at least one ("any"), case-insensitive. */
export function ruleMatches(
  rule: Pick<
    MailRule,
    "match" | "from_contains" | "to_contains" | "subject_contains" | "has_attachment"
  >,
  m: Pick<MessageSummary, "from" | "to" | "subject" | "hasAttachments">,
): boolean {
  const checks: boolean[] = [];
  if (rule.from_contains) checks.push(peopleMatch(m.from, rule.from_contains));
  if (rule.to_contains) checks.push(peopleMatch(m.to, rule.to_contains));
  if (rule.subject_contains)
    checks.push(lower(m.subject).includes(lower(rule.subject_contains).trim()));
  if (rule.has_attachment !== null && rule.has_attachment !== undefined) {
    checks.push(m.hasAttachments === rule.has_attachment);
  }
  if (checks.length === 0) return false;
  return rule.match === "any" ? checks.some(Boolean) : checks.every(Boolean);
}

/** What the rules decide for one message. */
export type Decision = {
  tags: string[];
  /** Projects to link the email to (ADR-0028 D6 "ligar ao projeto"). */
  linkProjects: string[];
  markRead: boolean;
  moveTo: string | null;
};

/** The rules (in order) that apply to `accountId`, folded into one decision for `m`. */
export function decide(rules: readonly MailRule[], accountId: string, m: MessageSummary): Decision {
  const decision: Decision = { tags: [], linkProjects: [], markRead: false, moveTo: null };
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.account_id !== null && rule.account_id !== accountId) continue;
    if (!ruleMatches(rule, m)) continue;
    if (rule.tag_id && !decision.tags.includes(rule.tag_id)) decision.tags.push(rule.tag_id);
    if (rule.link_project_id && !decision.linkProjects.includes(rule.link_project_id)) {
      decision.linkProjects.push(rule.link_project_id);
    }
    if (rule.mark_read) decision.markRead = true;
    if (rule.move_to) {
      decision.moveTo = rule.move_to;
      break; // a move ends the rules for this message
    }
  }
  return decision;
}

type TagRow = Database["public"]["Tables"]["mail_message_tags"]["Insert"];

/** At most `max` characters as Postgres counts them (code points), without NUL. */
function cut(value: string | null | undefined, max: number): string | null {
  const text = [...(value ?? "").slice(0, 2 * max).replace(/\u0000/g, "")].slice(0, max).join("");
  return text === "" ? null : text.replace(/\p{Surrogate}/gu, "");
}

/**
 * Tag rows for the decided messages: account + Message-ID, headers only. The headers are the
 * sender's, so each row is brought inside the table's limits, a message without a usable Message-ID
 * is counted as failed, and a copy of the same message is written once (one statement may not touch a
 * row twice). If the batch is still refused, the rows go one by one: one message cannot cost the rest
 * their tags.
 */
async function writeTags(
  db: Db,
  account: MailCredentials,
  pairs: readonly { m: MessageSummary; d: Decision }[],
): Promise<{ tagged: number; failed: number }> {
  let failed = 0;
  const rows = new Map<string, TagRow>();
  for (const { m, d } of pairs) {
    if (m.messageId === null || d.tags.length === 0) continue;
    const messageId = normaliseMessageId(m.messageId);
    if (messageId === null) {
      failed += d.tags.length;
      continue;
    }
    for (const tagId of d.tags) {
      rows.set(`${messageId} ${tagId}`, {
        account_id: account.id,
        message_id: messageId,
        tag_id: tagId,
        // Where it will be once the move (if any) is done; a hint either way.
        mailbox: d.moveTo ?? "INBOX",
        uid: m.uid,
        from_addr: cut(m.from[0]?.address, 320),
        from_name: cut(m.from[0]?.name, 200),
        subject: cut(m.subject, 998),
        sent_at: m.date,
      });
    }
  }
  if (rows.size === 0) return { tagged: 0, failed };
  const write = async (batch: TagRow[]): Promise<boolean> => {
    const { error } = await db
      .from("mail_message_tags")
      .upsert(batch, { onConflict: "account_id,message_id,tag_id" });
    return error === null;
  };
  const all = [...rows.values()];
  if (await write(all)) return { tagged: all.length, failed };
  if (all.length === 1) return { tagged: 0, failed: failed + 1 };
  let tagged = 0;
  for (const row of all) {
    if (await write([row])) tagged += 1;
    else failed += 1;
  }
  return { tagged, failed };
}

const LINK_LOOKUP_CHUNK = 50;

/**
 * The email interactions for the decided messages (headers only, `created_by =
 * 'mail-rules'`). Pairs already linked are read first and skipped, so "Aplicar às existentes" over
 * 500 messages writes only what is new; a message without a usable Message-ID is left alone.
 */
async function writeLinks(
  db: Db,
  account: MailCredentials,
  pairs: readonly { m: MessageSummary; d: Decision }[],
): Promise<{ linked: number; failed: number }> {
  const wanted = pairs.flatMap(({ m, d }) => {
    const messageId = normaliseMessageId(m.messageId);
    return messageId === null
      ? []
      : d.linkProjects.map((projectId) => ({ m, d, messageId, projectId }));
  });
  if (wanted.length === 0) return { linked: 0, failed: 0 };

  // In chunks: the ids travel in the request URL. A failed read only costs the shortcut: the
  // insert below answers "already linked" (23505) by itself.
  const done = new Set<string>();
  const ids = [...new Set(wanted.map((w) => w.messageId))];
  for (let i = 0; i < ids.length; i += LINK_LOOKUP_CHUNK) {
    const { data: existing, error } = await db
      .from("interactions")
      .select("project_id, mail_message_id")
      .eq("kind", "email")
      .in("mail_message_id", ids.slice(i, i + LINK_LOOKUP_CHUNK));
    if (error !== null) break;
    for (const row of existing ?? []) done.add(`${row.project_id} ${row.mail_message_id}`);
  }
  const todo = wanted.filter((w) => !done.has(`${w.projectId} ${w.messageId}`));
  if (todo.length === 0) return { linked: 0, failed: 0 };

  let own: Set<string>;
  try {
    own = await ownAddresses(db);
  } catch {
    // The tags are written and the cursor must still move: these links count as failed.
    return { linked: 0, failed: todo.length };
  }
  let linked = 0;
  let failed = 0;
  for (const { m, d, messageId, projectId } of todo) {
    const from = m.from[0]?.address?.toLowerCase() || null;
    const recipients = m.to.map((a) => a.address.toLowerCase()).filter((a) => a.includes("@"));
    try {
      const people = await matchContacts(db, counterpartAddresses(from, recipients, own));
      const written = await writeEmailLink(db, {
        projectId,
        accountId: account.id,
        messageId,
        // Where it will be once the move (if any) is done; a hint either way (as tags).
        mailbox: d.moveTo ?? "INBOX",
        uid: m.uid,
        from,
        subject: m.subject,
        date: m.date ?? m.receivedAt,
        direction: emailDirection(from, own),
        contactIds: people.map((p) => p.id),
        createdBy: "mail-rules",
      });
      if (!written.ok) failed += 1;
      else if (written.created) linked += 1;
    } catch {
      failed += 1;
    }
  }
  return { linked, failed };
}

/** Apply `rules` to some messages of one account (tags in torrelume, then read/move on the server). */
export async function applyToMessages(
  db: Db,
  account: MailCredentials,
  rules: readonly MailRule[],
  messages: readonly MessageSummary[],
): Promise<Omit<RulesCounts, "accounts">> {
  const pairs = messages.map((m) => ({ m, d: decide(rules, account.id, m) }));
  const acted = pairs.filter(
    ({ d }) => d.tags.length > 0 || d.linkProjects.length > 0 || d.markRead || d.moveTo !== null,
  );
  const tags = await writeTags(db, account, acted);
  // Before the move: a link records where the message was found and where it is going.
  const links = await writeLinks(db, account, acted);
  const server = await applyInboxActions(
    account,
    acted
      .filter(({ m, d }) => (d.markRead && !m.seen) || d.moveTo !== null)
      .map(({ m, d }) => ({ uid: m.uid, markRead: d.markRead && !m.seen, moveTo: d.moveTo })),
  );
  return {
    messages: messages.length,
    tagged: tags.tagged,
    linked: links.linked,
    read: server.read,
    moved: server.moved,
    failed: tags.failed + links.failed + server.failed,
  };
}

export type RulesDeps = {
  db: Db;
  /** Defaults to every account with a stored password. */
  accounts?: () => Promise<MailCredentials[]>;
  lock?: { running: boolean };
};

const processLock = { running: false };

/** One run over every account that has an enabled rule (its own or "todas as contas"). */
export async function runMailRules(deps: RulesDeps): Promise<RulesCounts & { busy?: true }> {
  const lock = deps.lock ?? processLock;
  if (lock.running) return { ...zero(), busy: true };
  lock.running = true;
  try {
    const counts = zero();
    const { data: rules, error } = await deps.db
      .from("mail_rules")
      .select("*")
      .eq("enabled", true)
      .order("sort_order")
      .order("created_at");
    if (error !== null) throw new Error("mail rules: read failed");
    if ((rules ?? []).length === 0) return counts;

    const accounts = await (
      deps.accounts ?? (async () => (await loadAllMailCredentials()).credentials)
    )();
    const global = rules!.some((r) => r.account_id === null);
    const wanted = accounts.filter((a) => global || rules!.some((r) => r.account_id === a.id));
    if (wanted.length === 0) return counts;

    const { data: cursors } = await deps.db
      .from("mail_rule_cursors")
      .select("account_id, uidvalidity, last_uid")
      .in(
        "account_id",
        wanted.map((a) => a.id),
      );

    for (const account of wanted) {
      counts.accounts += 1;
      try {
        const row = (cursors ?? []).find((c) => c.account_id === account.id);
        const scan = await scanInbox(
          account,
          row ? { uidValidity: row.uidvalidity, lastUid: row.last_uid } : null,
        );
        const done = await applyToMessages(deps.db, account, rules!, scan.messages);
        counts.messages += done.messages;
        counts.tagged += done.tagged;
        counts.linked += done.linked;
        counts.read += done.read;
        counts.moved += done.moved;
        counts.failed += done.failed;
        // The cursor moves after the work: a crash in between looks at those messages again, and
        // every action is safe to repeat (tags upsert, \Seen again, a moved message is gone).
        await deps.db.from("mail_rule_cursors").upsert({
          account_id: account.id,
          uidvalidity: scan.uidValidity,
          last_uid: scan.lastUid,
          updated_at: new Date().toISOString(),
        });
      } catch {
        counts.failed += 1;
      }
    }
    return counts;
  } finally {
    lock.running = false;
  }
}

/** "Aplicar às mensagens existentes": one rule over the newest `recent` INBOX messages. */
export async function applyRuleToRecent(
  db: Db,
  rule: MailRule,
  accounts: readonly MailCredentials[],
  recent = 500,
): Promise<RulesCounts> {
  const counts = zero();
  const targets = accounts.filter((a) => rule.account_id === null || rule.account_id === a.id);
  for (const account of targets) {
    counts.accounts += 1;
    try {
      const scan = await scanInbox(account, null, { recent });
      const done = await applyToMessages(db, account, [{ ...rule, enabled: true }], scan.messages);
      counts.messages += done.messages;
      counts.tagged += done.tagged;
      counts.linked += done.linked;
      counts.read += done.read;
      counts.moved += done.moved;
      counts.failed += done.failed;
    } catch {
      counts.failed += 1;
    }
  }
  return counts;
}

/* -------------------------------------------------------------------------------------------------- */
/* the cron route's handler                                                                            */
/* -------------------------------------------------------------------------------------------------- */

export type RulesCronOutcome = {
  readonly status: number;
  readonly body: (RulesCounts & { busy?: true }) | ErrorEnvelope;
  readonly log: Record<string, unknown>;
};

/** `POST /api/cron/mail-rules`: `X-Cron-Secret`, then one run; counts only in the answer and the log. */
export async function handleMailRulesCron(
  deps: RulesDeps & { cronSecret: string | undefined },
  request: Request,
): Promise<RulesCronOutcome> {
  try {
    if (!deps.cronSecret) throw ApiError.internal("CRON_SECRET is not configured");
    requireWebhookSecret(request.headers.get("X-Cron-Secret"), deps.cronSecret);
  } catch (error) {
    const apiError = toApiError(error);
    return {
      status: apiError.status,
      body: apiError.toEnvelope(),
      log: { route: "cron.mail-rules", status: apiError.status, error: apiError.code },
    };
  }
  try {
    const counts = await runMailRules(deps);
    return {
      status: 200,
      body: counts,
      log: { route: "cron.mail-rules", status: 200, error: null, ...counts },
    };
  } catch {
    const apiError = ApiError.internal("mail rules run failed");
    return {
      status: 500,
      body: apiError.toEnvelope(),
      log: { route: "cron.mail-rules", status: 500, error: "run_failed" },
    };
  }
}
