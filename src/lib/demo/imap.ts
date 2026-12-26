/**
 * A mail server for the demo: the part of imapflow's client the app calls, over the seeded messages.
 * `withImap` hands this to its callers instead of a connection, so the real listing, parsing and
 * sanitising code runs on real MIME. What a visitor does to a message (read, star, move, draft) is
 * kept in their own sandbox.
 */
import type { ImapFlow } from "imapflow";
import PostalMime from "postal-mime";

import { locale } from "@/i18n/config";
import { MailError, toMailError } from "../mail/errors";
import { MAX_ROW_BYTES } from "./constants";
import { mailRefusal } from "./mail-refusal";
import { DemoRefused, isDemoRefused } from "./refusal";
import { markRefused } from "./refused-cookie";
import { seedContext } from "./seed/context";
import { accountId, demoMessages, MAIL_FOLDERS, type DemoMessage } from "./seed/mailboxes";
import { demoStore } from "./store/global";
import type { SandboxStore } from "./store/sandbox";
import type { Json } from "./store/types";
import { requestContext, type VisitorContext } from "./visitor";

/** What the visitor changed: by `<account>:<uid>` of the seeded message, plus their drafts. */
type Change = { folder?: string; uid?: number; flags?: string[]; gone?: boolean };
type Draft = {
  account: string;
  folder: string;
  uid: number;
  raw: string;
  flags: string[];
  date: string;
};
type MailState = { changes: Record<string, Change>; drafts: Draft[]; next: number };
const NOTE = "mail";
const FRESH: MailState = { changes: {}, drafts: [], next: 1000 };

type Stored = {
  readonly key: string;
  readonly folder: string;
  readonly uid: number;
  readonly flags: ReadonlySet<string>;
  readonly raw: Buffer;
  readonly date: Date;
};

const encodeWord = (text: string): string =>
  /^[\x20-\x7e]*$/.test(text)
    ? text
    : `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;
const base64 = (text: string): string =>
  Buffer.from(text, "utf8").toString("base64").replace(/.{76}/g, "$&\r\n");

/** The message as a mail server would store it. */
export function toMime(message: DemoMessage): Buffer {
  const [name, address] = message.from;
  const part = (type: string, body: string, headers: string[] = []): string =>
    [
      `Content-Type: ${type}`,
      "Content-Transfer-Encoding: base64",
      ...headers,
      "",
      base64(body),
    ].join("\r\n");
  const multipart = (kind: string, boundary: string, parts: string[]): string =>
    [
      `Content-Type: multipart/${kind}; boundary="${boundary}"`,
      "",
      ...parts.flatMap((p) => [`--${boundary}`, p]),
      `--${boundary}--`,
      "",
    ].join("\r\n");
  const alternative = multipart("alternative", "demo-alt", [
    part("text/plain; charset=utf-8", message.text),
    part("text/html; charset=utf-8", message.html ?? message.text),
  ]);
  const attachments = (message.attachments ?? []).map((file) =>
    part(`${file.type}; name="${file.name}"`, file.content, [
      `Content-Disposition: attachment; filename="${file.name}"`,
    ]),
  );
  return Buffer.from(
    [
      `Message-ID: <${message.id}>`,
      `Date: ${new Date(message.date).toUTCString().replace("GMT", "+0000")}`,
      `From: ${encodeWord(name)} <${address}>`,
      `To: ${message.to}`,
      `Subject: ${encodeWord(message.subject)}`,
      "MIME-Version: 1.0",
      attachments.length === 0
        ? alternative
        : multipart("mixed", "demo-mixed", [alternative, ...attachments]),
    ].join("\r\n"),
    "utf8",
  );
}

const structureOf = (names: readonly string[]): object =>
  names.length === 0
    ? { type: "text/plain" }
    : {
        type: "multipart/mixed",
        childNodes: names.map((filename) => ({
          type: "application/octet-stream",
          disposition: "attachment",
          dispositionParameters: { filename },
        })),
      };

const seededMessages = new Map<number, readonly DemoMessage[]>();
function seeded(anchor: number): readonly DemoMessage[] {
  const known = seededMessages.get(anchor);
  if (known !== undefined) return known;
  if (seededMessages.size > 12) seededMessages.clear();
  const messages = demoMessages(seedContext(anchor, locale()));
  seededMessages.set(anchor, messages);
  return messages;
}

const addresses = (list: readonly { name?: string; address?: string }[] | undefined) =>
  (list ?? []).map((a) => ({ name: a.name ?? "", address: a.address ?? "" }));

type SearchQuery = Record<string, unknown> & { header?: Record<string, string> };
type FetchQuery = Record<string, unknown>;

export type FakeImapOptions = { readonly store: SandboxStore; readonly context: VisitorContext };

/** One "connection" of one visitor to one account. */
export class FakeImap {
  usable = true;
  mailbox: { path: string; uidValidity: bigint; uidNext: number } | false = false;

  constructor(
    private readonly account: string,
    private readonly options: FakeImapOptions,
  ) {}

  on(): this {
    return this;
  }
  async connect(): Promise<void> {}
  async logout(): Promise<void> {
    this.usable = false;
  }
  close(): void {
    this.usable = false;
  }

  /* ---- state ---- */

  private state(): MailState {
    const { store, context } = this.options;
    return structuredClone(
      (store.find(context.visitor)?.note(NOTE, FRESH as unknown as Json) ?? FRESH) as MailState,
    );
  }

  private save(state: MailState): void {
    const { store, context } = this.options;
    store.open(context.visitor, context.ip).setNote(NOTE, state as unknown as Json);
  }

  private messages(folder: string | null, state = this.state()): Stored[] {
    const { store, context } = this.options;
    const { anchor } = store.find(context.visitor)?.baseline ?? store.baseline(context.visitor);
    const stored: Stored[] = [];
    for (const message of seeded(anchor)) {
      if (accountId(message.account) !== this.account) continue;
      const key = `${this.account}:${message.uid}:${message.folder}`;
      const change = state.changes[key] ?? {};
      if (change.gone === true) continue;
      stored.push({
        key,
        folder: change.folder ?? message.folder,
        uid: change.uid ?? message.uid,
        flags: new Set(change.flags ?? message.flags),
        raw: toMime(message),
        date: new Date(message.date),
      });
    }
    state.drafts.forEach((draft) => {
      if (draft.account !== this.account) return;
      stored.push({
        key: `draft:${draft.uid}`,
        folder: draft.folder,
        uid: draft.uid,
        flags: new Set(draft.flags),
        raw: Buffer.from(draft.raw, "base64"),
        date: new Date(draft.date),
      });
    });
    return stored
      .filter((message) => folder === null || message.folder === folder)
      .sort((a, b) => a.uid - b.uid);
  }

  private selected(): string {
    if (this.mailbox === false) throw new Error("demo mail: no folder is selected");
    return this.mailbox.path;
  }

  private find(range: string): Stored[] {
    const wanted = uidRange(range);
    return this.messages(this.selected()).filter((message) => wanted(message.uid));
  }

  private update(
    range: string,
    edit: (message: Stored, state: MailState) => Change | null,
  ): Stored[] {
    const state = this.state();
    const found = this.find(range);
    for (const message of found) {
      const change = edit(message, state);
      const draft = state.drafts.find((d) => message.key === `draft:${d.uid}`);
      if (draft !== undefined) {
        if (change?.gone === true) state.drafts = state.drafts.filter((d) => d !== draft);
        else {
          if (change?.flags !== undefined) draft.flags = change.flags;
          if (change?.folder !== undefined) draft.folder = change.folder;
          if (change?.uid !== undefined) draft.uid = change.uid;
        }
      } else if (change !== null) {
        state.changes[message.key] = { ...state.changes[message.key], ...change };
      }
    }
    if (found.length > 0) this.save(state);
    return found;
  }

  /* ---- commands ---- */

  async list(options: { statusQuery?: object } = {}): Promise<unknown[]> {
    const all = this.messages(null);
    return MAIL_FOLDERS.map(({ path, specialUse }) => {
      const inside = all.filter((message) => message.folder === path);
      return {
        path,
        name: path,
        delimiter: "/",
        parentPath: "",
        specialUse,
        subscribed: true,
        flags: new Set<string>(),
        ...(options.statusQuery === undefined
          ? {}
          : {
              status: {
                messages: inside.length,
                unseen: inside.filter((m) => !m.flags.has("\\Seen")).length,
              },
            }),
      };
    });
  }

  async status(path: string): Promise<unknown> {
    const inside = this.messages(path);
    return {
      path,
      messages: inside.length,
      unseen: inside.filter((m) => !m.flags.has("\\Seen")).length,
    };
  }

  async getMailboxLock(path: string): Promise<{ path: string; release: () => void }> {
    if (!MAIL_FOLDERS.some((folder) => folder.path === path)) {
      throw Object.assign(new Error("no such folder"), { code: "NonExistent" });
    }
    const uids = this.messages(path).map((message) => message.uid);
    this.mailbox = { path, uidValidity: 1n, uidNext: Math.max(0, ...uids) + 1 };
    return { path, release: () => undefined };
  }

  async search(query: SearchQuery): Promise<number[]> {
    const matches = await Promise.all(
      this.messages(this.selected()).map(async (message) =>
        (await matchesSearch(message, query)) ? message.uid : null,
      ),
    );
    return matches.filter((uid): uid is number => uid !== null);
  }

  async fetchAll(range: string, query: FetchQuery): Promise<unknown[]> {
    return Promise.all(this.find(range).map((message) => fetched(message, query)));
  }

  async fetchOne(range: string, query: FetchQuery): Promise<unknown> {
    const [message] = this.find(range);
    return message === undefined ? false : fetched(message, query);
  }

  async messageFlagsAdd(range: string, flags: string[]): Promise<boolean> {
    this.update(range, (m) => ({ flags: [...new Set([...m.flags, ...flags])] }));
    return true;
  }

  async messageFlagsRemove(range: string, flags: string[]): Promise<boolean> {
    this.update(range, (m) => ({ flags: [...m.flags].filter((flag) => !flags.includes(flag)) }));
    return true;
  }

  async messageMove(range: string, destination: string): Promise<unknown> {
    const uidMap = new Map<number, number>();
    const moved = this.update(range, (message, state) => {
      state.next += 1;
      uidMap.set(message.uid, state.next);
      return { folder: destination, uid: state.next };
    });
    return moved.length === 0 ? false : { path: this.selected(), destination, uidMap };
  }

  async messageDelete(range: string): Promise<boolean> {
    return this.update(range, () => ({ gone: true })).length > 0;
  }

  async append(path: string, raw: Buffer | string, flags: string[] = []): Promise<unknown> {
    // Drafts are the visitor's own text. A copy in Sent would mean something was sent.
    if (path !== "Drafts") throw new DemoRefused();
    const bytes = Buffer.from(raw);
    if (bytes.byteLength > MAX_ROW_BYTES) throw new DemoRefused("too_long");
    const state = this.state();
    state.next += 1;
    state.drafts.push({
      account: this.account,
      folder: path,
      uid: state.next,
      raw: bytes.toString("base64"),
      flags,
      date: new Date().toISOString(),
    });
    this.save(state);
    return { path, uid: state.next };
  }
}

/** `5`, `3,7`, `1:40`, `120:*`. */
function uidRange(range: string): (uid: number) => boolean {
  const parts = String(range)
    .split(",")
    .map((part) => {
      const [from = "", to] = part.split(":");
      const low = Number(from);
      const high = to === undefined ? low : to === "*" ? Infinity : Number(to);
      return [low, high] as const;
    });
  return (uid) => parts.some(([low, high]) => uid >= low && uid <= high);
}

async function matchesSearch(message: Stored, query: SearchQuery): Promise<boolean> {
  if (typeof query.uid === "string" && !uidRange(query.uid)(message.uid)) return false;
  if (typeof query.seen === "boolean" && message.flags.has("\\Seen") !== query.seen) return false;
  if (typeof query.flagged === "boolean" && message.flags.has("\\Flagged") !== query.flagged)
    return false;
  if (query.since instanceof Date && message.date < query.since) return false;
  if (query.before instanceof Date && message.date >= query.before) return false;
  const wantedId = query.header?.["message-id"];
  const texts = { from: query.from, to: query.to, subject: query.subject };
  if (wantedId === undefined && Object.values(texts).every((v) => v === undefined)) return true;
  const { envelope } = await envelopeOf(message);
  if (wantedId !== undefined && envelope.messageId !== wantedId) return false;
  const has = (value: unknown, text: string): boolean =>
    typeof value !== "string" || text.toLowerCase().includes(value.toLowerCase());
  return (
    has(texts.from, JSON.stringify(envelope.from)) &&
    has(texts.to, JSON.stringify(envelope.to)) &&
    has(texts.subject, envelope.subject)
  );
}

async function envelopeOf(message: Stored) {
  const email = await PostalMime.parse(message.raw);
  const from = email.from === undefined ? [] : [email.from];
  return {
    envelope: {
      messageId: email.messageId ?? null,
      inReplyTo: email.inReplyTo ?? null,
      subject: email.subject ?? "",
      date: email.date === undefined ? message.date : new Date(email.date),
      from: addresses(from),
      to: addresses(email.to),
      cc: addresses(email.cc),
      bcc: addresses(email.bcc),
      replyTo: addresses(email.replyTo ?? from),
    },
    hasFiles: email.attachments.map((a) => a.filename ?? "file"),
  };
}

/** Only what was asked for, as imapflow does. */
async function fetched(message: Stored, query: FetchQuery): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { uid: message.uid, seq: message.uid };
  if (query.flags) out.flags = new Set(message.flags);
  if (query.internalDate) out.internalDate = message.date;
  if (query.size) out.size = message.raw.byteLength;
  if (query.source) out.source = message.raw;
  if (query.headers) out.headers = message.raw.subarray(0, message.raw.indexOf("\r\n\r\n") + 4);
  if (query.envelope || query.bodyStructure) {
    const { envelope, hasFiles } = await envelopeOf(message);
    if (query.envelope) out.envelope = envelope;
    if (query.bodyStructure) out.bodyStructure = structureOf(hasFiles);
  }
  return out;
}

/** The demo's `withImap`: the same work, on the visitor's fake mailbox. */
export async function withDemoImap<T>(
  account: { readonly username: string },
  work: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  const context = await requestContext();
  const store = demoStore();
  const baseline = store.find(context.visitor)?.baseline ?? store.baseline(context.visitor);
  const known = (baseline.tables.mail_accounts ?? []).find(
    (row) => row.username === account.username,
  );
  // "Test connection" with an account the visitor typed in: there is no server to test.
  if (known === undefined) throw await mailRefusal();
  const client = new FakeImap(String(known.id), { store, context });
  try {
    return await work(client as unknown as ImapFlow);
  } catch (error) {
    if (!isDemoRefused(error)) throw toMailError(error);
    await markRefused();
    throw new MailError("invalid", error.message);
  }
}
