/**
 * @vitest-environment node
 *
 * The unified inbox: merge by date, isolate failing accounts, page per account.
 */
import { describe, expect, it, vi } from "vitest";

import type { MailCredentials, MailPage, MessageSummary } from "./types";

vi.mock("./imap", () => ({ DEFAULT_PAGE_SIZE: 50, listMessages: vi.fn() }));
const { compareSummaries, unifiedInbox } = await import("./unified");

const acc = (id: string): MailCredentials => ({
  id,
  label: id.toUpperCase(),
  email: `${id}@example.test`,
  imapHost: "imap.example.test",
  imapPort: 993,
  imapTls: true,
  smtpHost: "smtp.example.test",
  smtpPort: 465,
  smtpTls: true,
  username: id,
  appendSent: true,
  sortOrder: 0,
  hasPassword: true,
  signatureHtml: null,
  fromName: null,
  password: "pw",
});

const msg = (accountId: string, uid: number, hour: number): MessageSummary => ({
  accountId,
  mailbox: "INBOX",
  uid,
  messageId: null,
  from: [],
  to: [],
  subject: `${accountId}-${uid}`,
  date: null,
  receivedAt: `2026-12-07T${String(hour).padStart(2, "0")}:00:00.000Z`,
  seen: false,
  flagged: false,
  hasAttachments: false,
});

describe("unifiedInbox", () => {
  it("merges every INBOX newest first", async () => {
    const pages: Record<string, MailPage> = {
      a: { messages: [msg("a", 10, 9), msg("a", 9, 3)], nextBeforeUid: null },
      b: { messages: [msg("b", 50, 12), msg("b", 49, 5)], nextBeforeUid: null },
    };
    const list = vi.fn(async (a: MailCredentials, mailbox: string) => {
      expect(mailbox).toBe("INBOX");
      return pages[a.id]!;
    });
    const r = await unifiedInbox([acc("a"), acc("b")], {}, list);
    expect(r.messages.map((m) => m.subject)).toEqual(["b-50", "a-10", "b-49", "a-9"]);
    expect(r.errors).toEqual([]);
    expect(r.cursors).toEqual({ a: null, b: null });
  });

  it("one account failing does not take the others down", async () => {
    const list = vi.fn(async (a: MailCredentials) => {
      if (a.id === "bad") throw Object.assign(new Error("Auth"), { authenticationFailed: true });
      return { messages: [msg(a.id, 1, 8)], nextBeforeUid: null };
    });
    const r = await unifiedInbox([acc("ok"), acc("bad")], {}, list);
    expect(r.messages.map((m) => m.accountId)).toEqual(["ok"]);
    expect(r.errors).toEqual([
      {
        accountId: "bad",
        label: "BAD",
        code: "auth_failed",
        message: expect.any(String) as string,
      },
    ]);
    expect(r.cursors).not.toHaveProperty("bad");
  });

  it("cuts at the limit and moves each cursor only past what was shown", async () => {
    const list = vi.fn(async (a: MailCredentials): Promise<MailPage> =>
      a.id === "a"
        ? { messages: [msg("a", 10, 10), msg("a", 9, 8), msg("a", 8, 2)], nextBeforeUid: 8 }
        : { messages: [msg("b", 5, 9), msg("b", 4, 1)], nextBeforeUid: 4 },
    );
    const r = await unifiedInbox([acc("a"), acc("b")], { limit: 3 }, list);
    expect(r.messages.map((m) => m.subject)).toEqual(["a-10", "b-5", "a-9"]);
    expect(r.cursors).toEqual({ a: 9, b: 5 });
  });

  /** A fake INBOX per account: `[uid, hour]`; pages like `listMessages` (highest UIDs below the cursor). */
  const mailboxes = (boxes: Record<string, [number, number][]>) =>
    vi.fn(
      async (
        a: MailCredentials,
        _mailbox: string,
        opts: { beforeUid?: number; limit?: number },
      ): Promise<MailPage> => {
        const below = boxes[a.id]!.filter(
          ([uid]) => opts.beforeUid === undefined || uid < opts.beforeUid,
        ).sort((x, y) => y[0] - x[0]);
        const page = below.slice(0, opts.limit ?? 50);
        return {
          messages: page.map(([uid, hour]) => msg(a.id, uid, hour)),
          nextBeforeUid: below.length > page.length ? page.at(-1)![0] : null,
        };
      },
    );

  /** Pages as the panel does: "Carregar mais" only while some cursor is not null. */
  async function readAll(accounts: MailCredentials[], list: ReturnType<typeof mailboxes>) {
    const seen: string[] = [];
    let cursors: Record<string, number | null> | undefined;
    for (let round = 0; round < 20; round++) {
      const r = await unifiedInbox(accounts, { limit: 3, ...(cursors ? { cursors } : {}) }, list);
      seen.push(...r.messages.map((m) => m.subject));
      cursors = { ...cursors, ...r.cursors };
      if (!Object.values(cursors).some((c) => c !== null)) return seen;
    }
    throw new Error("the inbox never finished paging");
  }

  it("never skips a message whose date is older than its UID suggests", async () => {
    // a-12 was moved back into INBOX: newest UID, oldest date.
    const list = mailboxes({
      a: [
        [12, 1],
        [11, 10],
        [10, 9],
        [9, 2],
      ],
      b: [[5, 8]],
    });
    const seen = await readAll([acc("a"), acc("b")], list);
    expect([...seen].sort()).toEqual(["a-10", "a-11", "a-12", "a-9", "b-5"]);
  });

  it("an account whose newest UID is an old message is not hidden when the others are done", async () => {
    // "a" fits on one page (cursor null); b-12 was moved back into INBOX and is the oldest by date.
    const list = mailboxes({
      a: [
        [5, 20],
        [4, 19],
      ],
      b: [
        [12, 1],
        [11, 18],
        [10, 17],
        [9, 16],
      ],
    });
    const first = await unifiedInbox([acc("a"), acc("b")], { limit: 3 }, list);
    // Either "b" shows something now, or its cursor keeps "Carregar mais" on screen.
    const bShown = first.messages.some((m) => m.accountId === "b");
    expect(bShown || (first.cursors.b ?? null) !== null).toBe(true);

    const seen = await readAll([acc("a"), acc("b")], list);
    expect([...seen].sort()).toEqual(["a-4", "a-5", "b-10", "b-11", "b-12", "b-9"]);
  });

  it("always makes progress, even when every account's newest UID is out of the cut", async () => {
    const list = mailboxes({
      a: [
        [9, 1],
        [8, 22],
        [7, 21],
      ],
      b: [
        [9, 2],
        [8, 23],
        [7, 20],
      ],
    });
    const first = await unifiedInbox([acc("a"), acc("b")], { limit: 3 }, list);
    expect(first.messages.length).toBeGreaterThan(0);
    const seen = await readAll([acc("a"), acc("b")], list);
    expect([...seen].sort()).toEqual(["a-7", "a-8", "a-9", "b-7", "b-8", "b-9"]);
  });

  it("passes cursors on and skips exhausted accounts", async () => {
    const list = vi.fn(async (): Promise<MailPage> => ({
      messages: [msg("a", 3, 1)],
      nextBeforeUid: null,
    }));
    const r = await unifiedInbox(
      [acc("a"), acc("b")],
      { limit: 10, cursors: { a: 4, b: null } },
      list,
    );
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }), "INBOX", {
      beforeUid: 4,
      limit: 10,
    });
    expect(r.cursors).toEqual({ a: null, b: null });
  });

  it("keeps a failed account's cursor so the next request retries that page", async () => {
    const list = vi.fn(async () => {
      throw Object.assign(new Error("t"), { code: "ETIMEDOUT" });
    });
    const r = await unifiedInbox([acc("a")], { cursors: { a: 7 } }, list);
    expect(r.cursors).toEqual({ a: 7 });
    expect(r.errors[0]).toMatchObject({ code: "timeout" });
  });

  it("orders by received time, falls back to the Date header, then a stable tie-break", () => {
    const x = { ...msg("a", 1, 0), receivedAt: null, date: "2026-12-07T05:00:00.000Z" };
    const y = msg("b", 2, 4);
    const z = msg("a", 3, 4);
    expect([y, x, z].sort(compareSummaries).map((m) => m.uid)).toEqual([1, 3, 2]);
  });
});
