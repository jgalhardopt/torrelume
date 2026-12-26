// @vitest-environment node
/** The app's own mail code on the fake server: `imap.ts`, `parse.ts` and `sanitize.ts` are real. */
import type { MailCredentials } from "../mail/types";
import type { VisitorContext } from "./visitor";

const context = vi.hoisted(() => ({ current: { visitor: null, ip: null } as VisitorContext }));
vi.mock("./flag", async (original) => ({ ...(await original<object>()), DEMO_MODE: true }));
vi.mock("./visitor", async (original) => ({
  ...(await original<object>()),
  requestContext: async () => context.current,
}));

import {
  fetchAttachment,
  fetchMessage,
  listDrafts,
  listMailboxes,
  listMessages,
  locateMessage,
  moveMessage,
  saveDraft,
  scanInbox,
  searchMessages,
  setFlags,
  verifyImap,
} from "../mail/imap";
import { sendMail } from "../mail/smtp";
import { cachedUnread, countUnread } from "../mail/unread";
import { accountId } from "./seed/mailboxes";
import { mintVisitor, parseVisitor } from "./visitor";

const account = {
  id: accountId("clients"),
  label: "Clientes",
  email: "hello@example.com",
  username: "hello@example.com",
  password: "demo",
  imapHost: "imap.example.com",
  imapPort: 993,
  imapTls: true,
  smtpHost: "smtp.example.com",
  smtpPort: 465,
  smtpTls: true,
} as MailCredentials;
const studio = {
  ...account,
  id: accountId("studio"),
  email: "robin@example.com",
  username: "robin@example.com",
};

const enter = () => {
  context.current = { visitor: parseVisitor(mintVisitor(), Date.now()), ip: null };
};
beforeEach(enter);

describe("the demo's mailbox", () => {
  it("lists folders and messages, newest first", async () => {
    const folders = await listMailboxes(account, { counts: true });
    expect(folders.find((folder) => folder.specialUse === "\\Inbox")).toMatchObject({
      messages: 6,
      unseen: 3,
    });
    const { messages, nextBeforeUid } = await listMessages(account, "INBOX", { limit: 2 });
    expect(messages.map((message) => message.uid)).toEqual([115, 114]);
    expect(messages[0]).toMatchObject({
      from: [{ name: "Maud Ellery", address: "maud@ferries.example.com" }],
      hasAttachments: true,
      seen: false,
    });
    expect(nextBeforeUid).toBe(114);
    expect((await listMessages(account, "INBOX", { beforeUid: 114 })).messages).toHaveLength(4);
  });

  it("runs the real parser: accents, attachments, and no script or remote image", async () => {
    const timetable = await fetchMessage(account, "INBOX", 115);
    expect(timetable?.subject).toBe("Horário de inverno: quando quiseres");
    const file = await fetchAttachment(account, "INBOX", 115, 0);
    expect(file.content.subarray(0, 5).toString()).toBe("%PDF-");

    const letter = await fetchMessage(studio, "INBOX", 45);
    expect(letter?.sanitizedHtml).toContain("Páginas que esperam por ti");
    expect(letter?.sanitizedHtml).not.toMatch(/<script|not in this mailbox/);
    expect(letter?.remoteImageCount).toBeGreaterThan(0);
    expect(letter?.sanitizedHtml).not.toMatch(/<img[^>]*\ssrc="https:/);
  });

  it("remembers what a visitor did, for them alone", async () => {
    await setFlags(account, "INBOX", 115, { seen: true, flagged: true });
    const moved = await moveMessage(account, "INBOX", 114, "archive");
    expect(moved.destination).toBe("Archive");
    const mine = await listMessages(account, "INBOX");
    expect(mine.messages.map((message) => message.uid)).not.toContain(114);
    expect(mine.messages.find((message) => message.uid === 115)).toMatchObject({
      seen: true,
      flagged: true,
    });
    const archived = (await listMessages(account, "Archive")).messages.find(
      (message) => message.uid === moved.uid,
    );
    expect(
      await locateMessage(account, archived!.messageId!, { mailbox: "INBOX", uid: 114 }),
    ).toEqual({ mailbox: "Archive", uid: moved.uid });

    enter();
    const theirs = await listMessages(account, "INBOX");
    expect(theirs.messages.map((message) => message.uid)).toContain(114);
    expect(theirs.messages.find((message) => message.uid === 115)?.seen).toBe(false);
  });

  it("does not share one visitor's unread count with the next", async () => {
    const count = () => cachedUnread(() => countUnread([account], [], new Date()));
    expect((await count()).total).toBe(3);
    await setFlags(account, "INBOX", 115, { seen: true });
    expect((await count()).total).toBe(2);
    enter();
    expect((await count()).total).toBe(3);
  });

  it("keeps drafts, replacing the version before", async () => {
    const draft = (text: string) =>
      `Message-ID: <d-${text}@example.com>\r\nX-Torrelume-Draft: 1\r\nFrom: hello@example.com\r\nSubject: ${text}\r\n\r\nHello`;
    const first = await saveDraft(account, draft("one"), "<d-one@example.com>");
    const second = await saveDraft(account, draft("two"), "<d-two@example.com>", {
      mailbox: first.mailbox,
      uid: first.uid!,
    });
    expect(second.replacedOld).toBe(true);
    expect((await listDrafts(account)).map((message) => message.subject)).toEqual(["two"]);
    await expect(
      saveDraft(account, draft("x".repeat(70_000)), "<x@example.com>"),
    ).rejects.toMatchObject({ message: expect.stringContaining("demasiado longo") });
  });

  it("searches headers and scans for rules", async () => {
    expect(
      (await searchMessages(account, "INBOX", { from: "bakery" }, 5)).messages.map((m) => m.uid),
    ).toEqual([112]);
    expect((await searchMessages(account, "INBOX", { unseen: true }, 5)).matched).toBe(3);
    const scan = await scanInbox(account, { uidValidity: 1, lastUid: 113 });
    expect(scan.messages.map((message) => message.uid)).toEqual([114, 115]);
  });

  it("sends nothing and tests no server", async () => {
    const refusal = { code: "invalid", message: "Não disponível na demonstração." };
    await expect(
      sendMail(account, {
        accountId: account.id,
        to: ["ida@bakery.example.com"],
        subject: "x",
        text: "x",
      }),
    ).rejects.toMatchObject(refusal);
    await expect(
      verifyImap({ ...account, username: "somebody@example.com" }),
    ).rejects.toMatchObject(refusal);
    await expect(fetchMessage(account, "Nowhere", 1)).rejects.toMatchObject({ name: "MailError" });
  });
});
