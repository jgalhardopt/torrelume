import { tr } from "@/i18n/mail";
import "server-only";

/**
 * Correio (ADR-0024 D1) — IMAP through imapflow 2, one connection per call.
 *
 * `withImap` connects (10 s greeting, 15 s connect, 15 s socket inactivity, logger off), runs the
 * work under an overall deadline (`MAIL_OP_TIMEOUT_MS`), and always logs out in `finally` (or closes
 * the socket if logout fails or the deadline hit). An `error` listener is always attached: an
 * unhandled `error` event would crash the Node process. Before any socket opens, the port must be
 * 993/143 and the host must pass `resolveMailHost` (net.ts: no IP literals, no internal names, no
 * private/CGNAT addresses); the connection goes to the vetted address with the name as servername.
 *
 * Every message operation addresses messages by **UID** (`{ uid: true }`), never by sequence number.
 * Listing and reading open the mailbox read-only (EXAMINE) and fetch the source with BODY.PEEK, so
 * opening a message does not mark it read; the panel calls `setFlags(…, { seen: true })` itself.
 */
import {
  ImapFlow,
  type ImapFlowOptions,
  type ListResponse,
  type MessageStructureObject,
} from "imapflow";

import { DEMO_MODE } from "../demo/flag";
import { MAIL_ERROR_MESSAGES, MailError, toMailError } from "./errors";
import { assertMailPort, resolveMailHost, type MailHostTarget } from "./net";
import { extractAttachment, parseMessage, type ExtractedAttachment } from "./parse";
import type {
  MailAccountInput,
  MailCredentials,
  MailPage,
  MailboxInfo,
  MessageDetail,
  MessageSummary,
  MoveTarget,
  SpecialUse,
} from "./types";

export const IMAP_TIMEOUTS = {
  connectionTimeout: 15_000,
  greetingTimeout: 10_000,
  socketTimeout: 15_000,
};
/** The whole operation (connect + work), after which the socket is closed. */
export const MAIL_OP_TIMEOUT_MS = 30_000;
/** A message larger than this is not downloaded for reading. */
export const MAX_MESSAGE_BYTES = 30 * 1024 * 1024;
export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

type ImapTarget = Pick<
  MailAccountInput,
  "imapHost" | "imapPort" | "imapTls" | "username" | "password"
>;

/**
 * imapflow options for a vetted target: connect to `target.address`, check TLS against the hostname
 * (`servername`), so a second DNS answer cannot move the connection (net.ts).
 */
export function imapOptions(account: ImapTarget, target: MailHostTarget): ImapFlowOptions {
  return {
    host: target.address,
    servername: target.servername,
    port: account.imapPort,
    secure: account.imapTls,
    // Not implicit TLS → STARTTLS is required; the connection never continues in cleartext.
    ...(account.imapTls ? {} : { doSTARTTLS: true }),
    auth: { user: account.username, pass: account.password },
    logger: false,
    emitLogs: false,
    disableAutoIdle: true,
    tls: { minVersion: "TLSv1.2", servername: target.servername },
    ...IMAP_TIMEOUTS,
  };
}

function deadline<T>(work: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      onTimeout();
      reject(new MailError("timeout", MAIL_ERROR_MESSAGES.timeout));
    }, ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** Opens a connection, runs `work`, always logs out. Every failure comes out as a `MailError`. */
export async function withImap<T>(
  account: ImapTarget,
  work: (client: ImapFlow) => Promise<T>,
  opts: { timeoutMs?: number } = {},
): Promise<T> {
  if (DEMO_MODE) return (await import("../demo/imap")).withDemoImap(account, work);
  const held: { client?: ImapFlow; timedOut: boolean } = { timedOut: false };
  try {
    return await deadline(
      (async () => {
        assertMailPort("imap", account.imapPort);
        const target = await resolveMailHost(account.imapHost);
        // The deadline may have passed while DNS answered: the caller already has its timeout and
        // `finally` already ran, so a socket opened now would never be logged out.
        if (held.timedOut) throw new MailError("timeout", MAIL_ERROR_MESSAGES.timeout);
        const client = new ImapFlow(imapOptions(account, target));
        held.client = client;
        // Without a listener an `error` event is thrown by EventEmitter and takes the process down.
        client.on("error", () => {});
        await client.connect();
        if (held.timedOut) throw new MailError("timeout", MAIL_ERROR_MESSAGES.timeout);
        return work(client);
      })(),
      opts.timeoutMs ?? MAIL_OP_TIMEOUT_MS,
      () => {
        held.timedOut = true;
        held.client?.close();
      },
    );
  } catch (err) {
    throw toMailError(err);
  } finally {
    const client = held.client;
    if (client && !held.timedOut) {
      try {
        if (client.usable) await client.logout();
        else client.close();
      } catch {
        client.close();
      }
    }
  }
}

/** Runs `work` with `path` selected, releasing the mailbox lock before the caller logs out. */
export async function withMailbox<T>(
  client: ImapFlow,
  path: string,
  work: () => Promise<T>,
  opts: { readOnly?: boolean } = {},
): Promise<T> {
  const lock = await client.getMailboxLock(path, { readOnly: opts.readOnly ?? false });
  try {
    return await work();
  } finally {
    lock.release();
  }
}

const SPECIAL_USES: ReadonlySet<string> = new Set([
  "\\Inbox",
  "\\Sent",
  "\\Trash",
  "\\Archive",
  "\\Junk",
  "\\Drafts",
  "\\All",
  "\\Flagged",
]);

export function toMailboxInfo(m: ListResponse): MailboxInfo {
  const specialUse =
    m.path.toUpperCase() === "INBOX"
      ? "\\Inbox"
      : m.specialUse && SPECIAL_USES.has(m.specialUse)
        ? (m.specialUse as SpecialUse)
        : null;
  const info: MailboxInfo = {
    path: m.path,
    name: m.name,
    delimiter: m.delimiter,
    parentPath: m.parentPath,
    specialUse,
    subscribed: m.subscribed,
    selectable: !m.flags.has("\\Noselect") && !m.flags.has("\\NonExistent"),
  };
  if (m.status?.messages !== undefined) info.messages = m.status.messages;
  if (m.status?.unseen !== undefined) info.unseen = m.status.unseen;
  return info;
}

async function listOn(client: ImapFlow, counts = false): Promise<MailboxInfo[]> {
  const list = await client.list(counts ? { statusQuery: { messages: true, unseen: true } } : {});
  return list.map(toMailboxInfo);
}

/** Every folder, with its special use (Gmail's `[Gmail]/…` included, detected by imapflow). */
export async function listMailboxes(
  account: MailCredentials,
  opts: { counts?: boolean } = {},
): Promise<MailboxInfo[]> {
  return withImap(account, (client) => listOn(client, opts.counts));
}

const ARCHIVE_NAMES = /^(archive|archives|arquivo|arquivados?|archivo)$/i;

/** The folder path for a move target, or null. Archive: `\Archive`, then `\All`, then by name. */
export function resolveTarget(mailboxes: MailboxInfo[], target: MoveTarget): string | null {
  if (typeof target === "object") {
    return mailboxes.some((m) => m.path === target.path && m.selectable) ? target.path : null;
  }
  const byUse = (use: SpecialUse) =>
    mailboxes.find((m) => m.specialUse === use && m.selectable)?.path;
  switch (target) {
    case "inbox":
      return byUse("\\Inbox") ?? "INBOX";
    case "trash":
      return byUse("\\Trash") ?? null;
    case "junk":
      return byUse("\\Junk") ?? null;
    case "archive":
      return (
        byUse("\\Archive") ??
        byUse("\\All") ??
        mailboxes.find((m) => m.selectable && ARCHIVE_NAMES.test(m.name))?.path ??
        null
      );
  }
}

/**
 * The list's paperclip, from BODYSTRUCTURE alone. A named part counts unless it is inline **and**
 * has a Content-ID (a `cid:` image of the HTML body); Apple Mail marks plain files inline too, and
 * those are listed when the message is opened (parse.ts).
 */
function hasAttachment(node: MessageStructureObject | undefined): boolean {
  if (!node) return false;
  if (node.disposition?.toLowerCase() === "attachment") return true;
  const named = node.dispositionParameters?.filename ?? node.parameters?.name;
  const cidImage = node.disposition?.toLowerCase() === "inline" && Boolean(node.id);
  if (named && !node.type.startsWith("multipart/") && !cidImage) {
    return true;
  }
  return (node.childNodes ?? []).some(hasAttachment);
}

function iso(value: Date | string | undefined): string | null {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

type Fetched = Awaited<ReturnType<ImapFlow["fetchAll"]>>[number];

export function toSummary(accountId: string, mailbox: string, m: Fetched): MessageSummary {
  const env = m.envelope;
  const addr = (list: { name?: string; address?: string }[] | undefined) =>
    (list ?? []).map((a) => ({ name: a.name ?? "", address: a.address ?? "" }));
  const summary: MessageSummary = {
    accountId,
    mailbox,
    uid: m.uid,
    messageId: env?.messageId ?? null,
    from: addr(env?.from),
    to: addr(env?.to),
    subject: env?.subject ?? "",
    date: iso(env?.date),
    receivedAt: iso(m.internalDate),
    seen: m.flags?.has("\\Seen") ?? false,
    flagged: m.flags?.has("\\Flagged") ?? false,
    hasAttachments: hasAttachment(m.bodyStructure),
  };
  if (m.size !== undefined) summary.size = m.size;
  return summary;
}

/**
 * One page of a folder, newest first: the `limit` highest UIDs below `beforeUid` (all UIDs when
 * absent). `nextBeforeUid` is the lowest UID on the page while older messages remain.
 */
export async function listMessages(
  account: MailCredentials,
  mailbox: string,
  opts: { beforeUid?: number; limit?: number } = {},
): Promise<MailPage> {
  const limit = Math.min(Math.max(1, Math.floor(opts.limit ?? DEFAULT_PAGE_SIZE)), MAX_PAGE_SIZE);
  const before = opts.beforeUid;
  if (before !== undefined && (!Number.isInteger(before) || before <= 1)) {
    return { messages: [], nextBeforeUid: null };
  }
  return withImap(account, (client) =>
    withMailbox(
      client,
      mailbox,
      async () => {
        const found = await client.search(before ? { uid: `1:${before - 1}` } : { all: true }, {
          uid: true,
        });
        const uids = (Array.isArray(found) ? found : [])
          .filter((u) => before === undefined || u < before)
          .sort((a, b) => a - b);
        const page = uids.slice(-limit);
        if (page.length === 0) return { messages: [], nextBeforeUid: null };
        const fetched = await client.fetchAll(
          page.join(","),
          {
            uid: true,
            flags: true,
            envelope: true,
            bodyStructure: true,
            internalDate: true,
            size: true,
          },
          { uid: true },
        );
        const messages = fetched
          .map((m) => toSummary(account.id, mailbox, m))
          .sort((a, b) => b.uid - a.uid);
        return { messages, nextBeforeUid: uids.length > page.length ? page[0]! : null };
      },
      { readOnly: true },
    ),
  );
}

/**
 * The whole message. imapflow sends `source` as `BODY.PEEK[]`, never `BODY[]`, so fetching it does
 * not set `\Seen` (imap-agent.test.ts asserts the compiled command).
 */
export const SOURCE_FETCH = { uid: true, source: true } as const;

/**
 * What a list row needs: envelope, flags, BODYSTRUCTURE, INTERNALDATE, size. No body section at
 * all, so nothing here can set `\Seen` either.
 */
export const SUMMARY_FETCH = {
  uid: true,
  flags: true,
  envelope: true,
  bodyStructure: true,
  internalDate: true,
  size: true,
} as const;

async function fetchSource(
  client: ImapFlow,
  uid: number,
): Promise<{ source: Buffer; seen: boolean; flagged: boolean } | null> {
  const head = await client.fetchOne(
    String(uid),
    { uid: true, size: true, flags: true },
    { uid: true },
  );
  if (!head) return null;
  if ((head.size ?? 0) > MAX_MESSAGE_BYTES) {
    throw new MailError("too_large", tr("Message too large to open here."));
  }
  const full = await client.fetchOne(String(uid), SOURCE_FETCH, { uid: true });
  if (!full || !full.source) return null;
  return {
    source: full.source,
    seen: head.flags?.has("\\Seen") ?? false,
    flagged: head.flags?.has("\\Flagged") ?? false,
  };
}

/** The raw message (for forwarding as an attachment or re-parsing), or null. */
export async function fetchRawMessage(
  account: MailCredentials,
  mailbox: string,
  uid: number,
): Promise<Buffer | null> {
  return withImap(account, (client) =>
    withMailbox(client, mailbox, async () => (await fetchSource(client, uid))?.source ?? null, {
      readOnly: true,
    }),
  );
}

/** One message, parsed and sanitised, or null when the UID is gone. Does not mark it read. */
export async function fetchMessage(
  account: MailCredentials,
  mailbox: string,
  uid: number,
): Promise<MessageDetail | null> {
  const got = await withImap(account, (client) =>
    withMailbox(client, mailbox, () => fetchSource(client, uid), { readOnly: true }),
  );
  if (!got) return null;
  return parseMessage(got.source, {
    accountId: account.id,
    mailbox,
    uid,
    seen: got.seen,
    flagged: got.flagged,
  });
}

/** One attachment's bytes, by `AttachmentMeta.index`. */
export async function fetchAttachment(
  account: MailCredentials,
  mailbox: string,
  uid: number,
  index: number,
): Promise<ExtractedAttachment> {
  const raw = await fetchRawMessage(account, mailbox, uid);
  if (!raw) throw new MailError("not_found", tr("Message not found."));
  return extractAttachment(raw, index);
}

/** Sets or clears \Seen and \Flagged on one message. */
export async function setFlags(
  account: MailCredentials,
  mailbox: string,
  uid: number,
  flags: { seen?: boolean; flagged?: boolean },
): Promise<void> {
  const add: string[] = [];
  const remove: string[] = [];
  if (flags.seen !== undefined) (flags.seen ? add : remove).push("\\Seen");
  if (flags.flagged !== undefined) (flags.flagged ? add : remove).push("\\Flagged");
  if (add.length === 0 && remove.length === 0) return;
  await withImap(account, (client) =>
    withMailbox(client, mailbox, async () => {
      if (add.length > 0) await client.messageFlagsAdd(String(uid), add, { uid: true });
      if (remove.length > 0) await client.messageFlagsRemove(String(uid), remove, { uid: true });
    }),
  );
}

/** Moves one message to Trash / Archive / Junk / INBOX / a path. Returns the destination and new UID. */
export async function moveMessage(
  account: MailCredentials,
  mailbox: string,
  uid: number,
  target: MoveTarget,
): Promise<{ destination: string; uid: number | null }> {
  return withImap(account, async (client) => {
    const destination = resolveTarget(await listOn(client), target);
    if (!destination) {
      throw new MailError("no_folder", tr("This account does not have the destination folder."));
    }
    if (destination === mailbox) return { destination, uid };
    return withMailbox(client, mailbox, async () => {
      const res = await client.messageMove(String(uid), destination, { uid: true });
      if (!res) throw new MailError("not_found", tr("Message not found."));
      return { destination, uid: res.uidMap?.get(uid) ?? null };
    });
  });
}

/** APPENDs a sent message to the account's `\Sent` folder with `\Seen`. */
export async function appendToSent(
  account: MailCredentials,
  raw: Buffer | string,
): Promise<{ path: string }> {
  return withImap(account, async (client) => {
    const path = (await listOn(client)).find(
      (m) => m.specialUse === "\\Sent" && m.selectable,
    )?.path;
    if (!path) throw new MailError("no_folder", tr("This account has no sent folder."));
    const res = await client.append(path, raw, ["\\Seen"], new Date());
    if (!res)
      throw new MailError("server_error", tr("The server refused to save the copy in Sent."));
    return { path };
  });
}

const DRAFTS_NAMES = /^(drafts?|rascunhos?|borradores)$/i;

/** ADR-0028 D3 — the account's Drafts folder: `\Drafts`, else by name. */
export function draftsPath(mailboxes: MailboxInfo[]): string | null {
  return (
    mailboxes.find((m) => m.specialUse === "\\Drafts" && m.selectable)?.path ??
    mailboxes.find((m) => m.selectable && DRAFTS_NAMES.test(m.name))?.path ??
    null
  );
}

/**
 * ADR-0028 D3 — save a draft: APPEND the new version to Drafts with `\Draft \Seen`, **then** delete
 * the version it replaces. A failed delete leaves two copies, never none (`replacedOld: false`).
 * The new UID comes from UIDPLUS, else from a search on its Message-ID.
 */
export async function saveDraft(
  account: MailCredentials,
  raw: Buffer | string,
  messageId: string,
  replaces?: { mailbox: string; uid: number } | null,
): Promise<{ mailbox: string; uid: number | null; replacedOld: boolean }> {
  return withImap(account, async (client) => {
    const path = draftsPath(await listOn(client));
    if (!path) throw new MailError("no_folder", tr("This account has no drafts folder."));
    const res = await client.append(path, raw, ["\\Draft", "\\Seen"], new Date());
    if (!res) throw new MailError("server_error", tr("The server refused to save the draft."));
    let uid = typeof res.uid === "number" ? res.uid : null;
    if (uid === null) {
      uid = await withMailbox(client, path, async () => {
        const found = await client.search({ header: { "message-id": messageId } }, { uid: true });
        const list = Array.isArray(found) ? found : [];
        return list.length > 0 ? Math.max(...list) : null;
      });
    }
    let replacedOld = false;
    if (replaces && !(replaces.mailbox === path && replaces.uid === uid)) {
      try {
        replacedOld = await withMailbox(client, replaces.mailbox, async () => {
          const old = await client.fetchOne(
            String(replaces.uid),
            { flags: true, headers: ["x-torrelume-draft"] },
            { uid: true },
          );
          // Only a draft torrelume wrote: one from Gmail or the phone is kept beside the new copy.
          if (!old || !old.flags?.has("\\Draft") || !isTorrelumeDraft(old.headers)) return false;
          return Boolean(await client.messageDelete(String(replaces.uid), { uid: true }));
        });
      } catch {
        replacedOld = false;
      }
    }
    return { mailbox: path, uid, replacedOld };
  });
}

function isTorrelumeDraft(headers: Buffer | undefined): boolean {
  return headers !== undefined && /^x-torrelume-draft:\s*1/im.test(headers.toString("utf8"));
}

/** ADR-0028 D3 — delete one draft. Refuses a message without `\Draft` (never a real mail). */
export async function deleteDraft(
  account: MailCredentials,
  mailbox: string,
  uid: number,
): Promise<void> {
  await withImap(account, (client) =>
    withMailbox(client, mailbox, async () => {
      const found = await client.fetchOne(String(uid), { flags: true }, { uid: true });
      if (!found) throw new MailError("not_found", tr("The draft no longer exists."));
      if (!found.flags?.has("\\Draft"))
        throw new MailError("invalid", tr("This message is not a draft."));
      await client.messageDelete(String(uid), { uid: true });
    }),
  );
}

/** ADR-0028 D3 — the newest drafts of one account (its Drafts folder), or none when it has no folder. */
export async function listDrafts(
  account: MailCredentials,
  limit = DEFAULT_PAGE_SIZE,
): Promise<MessageSummary[]> {
  const path = draftsPath(await listMailboxes(account));
  if (!path) return [];
  return (await listMessages(account, path, { limit })).messages;
}

/**
 * Where a message is now, by its Message-ID: the hinted folder first, then INBOX, then
 * the archive-like folders (`\All`, `\Archive`), then Sent. Null when it is in none of them.
 */
export async function locateMessage(
  account: MailCredentials,
  messageId: string,
  hint: { mailbox: string; uid: number },
): Promise<{ mailbox: string; uid: number } | null> {
  return withImap(account, async (client) => {
    const boxes = await listOn(client);
    const byUse = (use: SpecialUse) =>
      boxes.find((m) => m.specialUse === use && m.selectable)?.path;
    const order = [
      hint.mailbox,
      "INBOX",
      byUse("\\All"),
      byUse("\\Archive"),
      byUse("\\Sent"),
    ].filter(
      (p, i, all): p is string =>
        typeof p === "string" &&
        all.indexOf(p) === i &&
        boxes.some((m) => m.path === p && m.selectable),
    );
    for (const path of order) {
      const found = await withMailbox(client, path, async () => {
        const uids = await client.search({ header: { "message-id": messageId } }, { uid: true });
        const list = Array.isArray(uids) ? uids : [];
        return list.length > 0 ? Math.max(...list) : null;
      }).catch(() => null);
      if (found !== null) return { mailbox: path, uid: found };
    }
    return null;
  });
}

/** What a rules run saw in INBOX. */
export type InboxScan = {
  /** INBOX UIDVALIDITY now. */
  uidValidity: number;
  /** The cursor to store: the last UID looked at (or the newest, on a first or restarted scan). */
  lastUid: number;
  /** New messages, oldest first (envelope, flags, attachment marker; no body). */
  messages: MessageSummary[];
  /** True when there was no cursor or UIDVALIDITY changed: nothing was looked at, the cursor starts now. */
  restarted: boolean;
};

const SCAN_FIELDS = {
  uid: true,
  flags: true,
  envelope: true,
  bodyStructure: true,
  internalDate: true,
  size: true,
} as const;

/**
 * ADR-0028 D6 — the INBOX messages after `cursor` (at most `max`, oldest first). With
 * `recent`, the newest `recent` messages instead, the cursor untouched ("aplicar às existentes").
 * A missing cursor or a changed UIDVALIDITY returns no message and a cursor at the newest UID, so
 * old mail is never re-filtered.
 */
export async function scanInbox(
  account: MailCredentials,
  cursor: { uidValidity: number; lastUid: number } | null,
  opts: { max?: number; recent?: number } = {},
): Promise<InboxScan> {
  const max = opts.max ?? 200;
  return withImap(account, (client) =>
    withMailbox(client, "INBOX", async () => {
      const box = client.mailbox;
      const uidValidity = box ? Number(box.uidValidity) : 0;
      const newest = box ? Math.max(0, Number(box.uidNext) - 1) : 0;
      const fetchSummaries = async (uids: number[]) => {
        if (uids.length === 0) return [];
        const fetched = await client.fetchAll(uids.join(","), SCAN_FIELDS, { uid: true });
        return fetched.map((m) => toSummary(account.id, "INBOX", m)).sort((a, b) => a.uid - b.uid);
      };
      if (opts.recent !== undefined) {
        const all = await client.search({ all: true }, { uid: true });
        const uids = (Array.isArray(all) ? all : []).sort((a, b) => a - b).slice(-opts.recent);
        return {
          uidValidity,
          lastUid: cursor?.lastUid ?? newest,
          messages: await fetchSummaries(uids),
          restarted: false,
        };
      }
      if (cursor === null || cursor.uidValidity !== uidValidity) {
        return { uidValidity, lastUid: newest, messages: [], restarted: true };
      }
      if (newest <= cursor.lastUid) {
        return { uidValidity, lastUid: cursor.lastUid, messages: [], restarted: false };
      }
      const found = await client.search({ uid: `${cursor.lastUid + 1}:*` }, { uid: true });
      const uids = (Array.isArray(found) ? found : [])
        .filter((u) => u > cursor.lastUid)
        .sort((a, b) => a - b)
        .slice(0, max);
      const messages = await fetchSummaries(uids);
      const lastUid = uids.length > 0 ? uids[uids.length - 1]! : cursor.lastUid;
      return { uidValidity, lastUid, messages, restarted: false };
    }),
  );
}

/**
 * The server side of rules on INBOX in one connection: `\Seen` on the messages to mark
 * read, then the moves grouped by folder. Returns what was done; a failed group is counted, not thrown.
 */
export async function applyInboxActions(
  account: MailCredentials,
  items: readonly { uid: number; markRead: boolean; moveTo: string | null }[],
): Promise<{ read: number; moved: number; failed: number }> {
  const result = { read: 0, moved: 0, failed: 0 };
  if (items.length === 0) return result;
  await withImap(account, (client) =>
    withMailbox(client, "INBOX", async () => {
      const toRead = items.filter((i) => i.markRead).map((i) => i.uid);
      if (toRead.length > 0) {
        try {
          await client.messageFlagsAdd(toRead.join(","), ["\\Seen"], { uid: true });
          result.read = toRead.length;
        } catch {
          result.failed += toRead.length;
        }
      }
      const byFolder = new Map<string, number[]>();
      for (const item of items) {
        if (item.moveTo)
          byFolder.set(item.moveTo, [...(byFolder.get(item.moveTo) ?? []), item.uid]);
      }
      for (const [folder, uids] of byFolder) {
        try {
          await client.messageMove(uids.join(","), folder, { uid: true });
          result.moved += uids.length;
        } catch {
          result.failed += uids.length;
        }
      }
    }),
  );
  return result;
}

/** Header criteria an agent may search by (ADR-0026 D4: never the body text). */
export type HeaderSearch = {
  from?: string;
  to?: string;
  subject?: string;
  /** IMAP SINCE / BEFORE compare the internal date by day (RFC 3501). */
  since?: Date;
  before?: Date;
  unseen?: boolean;
  flagged?: boolean;
};

/** The imapflow search object for `HeaderSearch`; `{ all: true }` when nothing is set. */
export function headerSearchQuery(criteria: HeaderSearch): Record<string, unknown> {
  const query: Record<string, unknown> = {};
  if (criteria.from) query.from = criteria.from;
  if (criteria.to) query.to = criteria.to;
  if (criteria.subject) query.subject = criteria.subject;
  if (criteria.since) query.since = criteria.since;
  if (criteria.before) query.before = criteria.before;
  if (criteria.unseen !== undefined) query.seen = !criteria.unseen;
  if (criteria.flagged !== undefined) query.flagged = criteria.flagged;
  return Object.keys(query).length > 0 ? query : { all: true };
}

/**
 * ADR-0026 D5 — the newest `limit` messages of a folder that match header criteria,
 * newest first, plus how many matched. Read-only: the folder is opened with EXAMINE, the fetch asks
 * for no body section, and nothing sets or clears a flag.
 */
export async function searchMessages(
  account: MailCredentials,
  mailbox: string,
  criteria: HeaderSearch,
  limit: number,
): Promise<{ messages: MessageSummary[]; matched: number }> {
  const take = Math.min(Math.max(1, Math.floor(limit)), MAX_PAGE_SIZE);
  return withImap(account, (client) =>
    withMailbox(
      client,
      mailbox,
      async () => {
        const found = await client.search(headerSearchQuery(criteria), { uid: true });
        const uids = (Array.isArray(found) ? found : []).sort((a, b) => a - b);
        const page = uids.slice(-take);
        if (page.length === 0) return { messages: [], matched: uids.length };
        const fetched = await client.fetchAll(page.join(","), SUMMARY_FETCH, { uid: true });
        const messages = fetched
          .map((m) => toSummary(account.id, mailbox, m))
          .sort((a, b) => b.uid - a.uid);
        return { messages, matched: uids.length };
      },
      { readOnly: true },
    ),
  );
}

/** One message's list row (no body), or null when the UID is gone. Read-only. */
export async function fetchSummary(
  account: MailCredentials,
  mailbox: string,
  uid: number,
): Promise<MessageSummary | null> {
  return withImap(account, (client) =>
    withMailbox(
      client,
      mailbox,
      async () => {
        const found = await client.fetchOne(String(uid), SUMMARY_FETCH, { uid: true });
        return found ? toSummary(account.id, mailbox, found) : null;
      },
      { readOnly: true },
    ),
  );
}

/** IMAP half of "Testar ligação": connect, log in, log out. */
export async function verifyImap(account: ImapTarget): Promise<void> {
  await withImap(account, async () => undefined);
}
