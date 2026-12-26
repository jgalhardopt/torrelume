/**
 * @vitest-environment node
 *
 * IMAP calls with imapflow mocked: no socket is ever opened.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PLAIN } from "./__fixtures__/messages";
import { MailError } from "./errors";
import type { MailCredentials, MailboxInfo } from "./types";

type Fake = ReturnType<typeof makeFake>;
const instances: Fake[] = [];
let setup: (f: Fake) => void = () => {};

function makeFake(options: unknown) {
  const lock = { path: "", release: vi.fn() };
  return {
    options,
    usable: true,
    on: vi.fn(),
    connect: vi.fn(async () => {}),
    logout: vi.fn(async () => {}),
    close: vi.fn(),
    list: vi.fn(async (_opts?: unknown): Promise<unknown[]> => []),
    getMailboxLock: vi.fn(async (path: string, _opts?: unknown) => ({ ...lock, path })),
    lock,
    search: vi.fn(async (_q: unknown, _o?: unknown): Promise<number[] | false> => []),
    fetchAll: vi.fn(async (_r: string, _q: unknown, _o?: unknown): Promise<unknown[]> => []),
    fetchOne: vi.fn(async (_r: string, _q: unknown, _o?: unknown): Promise<unknown> => false),
    messageFlagsAdd: vi.fn(async () => true),
    messageFlagsRemove: vi.fn(async () => true),
    messageMove: vi.fn(async (_r?: unknown, _f?: unknown, _o?: unknown): Promise<unknown> => ({
      uidMap: new Map([[42, 900]]),
    })),
    append: vi.fn(async (): Promise<unknown> => ({ destination: "Sent", uid: 5 })),
    messageDelete: vi.fn(async (_r: string, _o?: unknown): Promise<boolean> => true),
    mailbox: { uidValidity: BigInt(7), uidNext: 11 } as { uidValidity: bigint; uidNext: number },
  };
}

const resolveMailHost = vi.fn(async (host: string) => ({
  address: "93.184.216.34",
  family: 4,
  servername: host,
}));
vi.mock("./net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./net")>()),
  resolveMailHost,
}));
const target = { address: "93.184.216.34", family: 4 as const, servername: "imap.example.com" };

vi.mock("imapflow", () => ({
  ImapFlow: vi.fn(function (this: unknown, options: unknown) {
    const f = makeFake(options);
    instances.push(f);
    setup(f);
    return f;
  }),
}));

const {
  appendToSent,
  deleteDraft,
  draftsPath,
  locateMessage,
  scanInbox,
  applyInboxActions,
  saveDraft,
  toMailboxInfo,
  fetchMessage,
  imapOptions,
  listMailboxes,
  listMessages,
  moveMessage,
  resolveTarget,
  setFlags,
  toSummary,
  verifyImap,
  withImap,
} = await import("./imap");

const account: MailCredentials = {
  id: "acc-1",
  label: "Studio",
  email: "alex@example.test",
  imapHost: "imap.example.com",
  imapPort: 993,
  imapTls: true,
  smtpHost: "smtp.example.com",
  smtpPort: 465,
  smtpTls: true,
  username: "alex@example.test",
  appendSent: true,
  sortOrder: 0,
  hasPassword: true,
  signatureHtml: null,
  fromName: null,
  password: "secret-pw",
};

const listing = (entries: { path: string; specialUse?: string; flags?: string[] }[]) =>
  entries.map((e) => ({
    path: e.path,
    name: e.path.split("/").at(-1),
    delimiter: "/",
    parentPath: e.path.includes("/") ? e.path.split("/")[0] : "",
    flags: new Set(e.flags ?? []),
    specialUse: e.specialUse,
    subscribed: true,
    listed: true,
  }));

const last = () => instances.at(-1)!;

beforeEach(() => {
  resolveMailHost.mockClear();
  instances.length = 0;
  setup = () => {};
});
afterEach(() => {
  vi.useRealTimers();
});

describe("imapOptions", () => {
  it("implicit TLS, timeouts, no logger, no auto-IDLE", () => {
    expect(imapOptions(account, target)).toMatchObject({
      host: "93.184.216.34",
      servername: "imap.example.com",
      tls: { servername: "imap.example.com" },
      port: 993,
      secure: true,
      auth: { user: "alex@example.test", pass: "secret-pw" },
      logger: false,
      disableAutoIdle: true,
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 15_000,
    });
    expect(imapOptions(account, target)).not.toHaveProperty("doSTARTTLS");
  });

  it("requires STARTTLS when the account is not implicit TLS", () => {
    expect(imapOptions({ ...account, imapTls: false, imapPort: 143 }, target)).toMatchObject({
      secure: false,
      doSTARTTLS: true,
    });
  });
});

describe("withImap", () => {
  it("attaches an error listener and logs out after the work", async () => {
    expect(await withImap(account, async () => "done")).toBe("done");
    expect(last().on).toHaveBeenCalledWith("error", expect.any(Function));
    expect(last().logout).toHaveBeenCalledTimes(1);
  });

  it("logs out when the work throws, and wraps the error", async () => {
    await expect(
      withImap(account, async () => {
        throw Object.assign(new Error("boom"), { code: "ECONNRESET" });
      }),
    ).rejects.toMatchObject({ name: "MailError", code: "connect_failed" });
    expect(last().logout).toHaveBeenCalledTimes(1);
  });

  it("maps a refused login to `auth` and closes instead of logging out", async () => {
    setup = (f) => {
      f.connect.mockRejectedValue(Object.assign(new Error("Auth"), { authenticationFailed: true }));
      f.usable = false;
    };
    const err = await withImap(account, async () => 1).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MailError);
    expect((err as MailError).code).toBe("auth_failed");
    expect((err as MailError).message).not.toContain("secret-pw");
    expect(last().close).toHaveBeenCalled();
    expect(last().logout).not.toHaveBeenCalled();
  });

  it("closes the socket when logout itself fails", async () => {
    setup = (f) => f.logout.mockRejectedValue(new Error("gone"));
    await withImap(account, async () => 1);
    expect(last().close).toHaveBeenCalled();
  });

  it("gives up after the deadline and closes the socket", async () => {
    vi.useFakeTimers();
    setup = (f) => f.connect.mockImplementation(() => new Promise(() => {}));
    const p = withImap(account, async () => 1, { timeoutMs: 1000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1001);
    const err = await p;
    expect((err as MailError).code).toBe("timeout");
    expect(last().close).toHaveBeenCalled();
    expect(last().logout).not.toHaveBeenCalled();
  });

  it("a deadline hit while DNS is still resolving never opens a socket afterwards", async () => {
    vi.useFakeTimers();
    let answer!: (v: { address: string; family: number; servername: string }) => void;
    resolveMailHost.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const work = vi.fn(async () => 1);
    const p = withImap(account, work, { timeoutMs: 1000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1001);
    expect(((await p) as MailError).code).toBe("timeout");
    // DNS answers late: the caller was already told "timeout", so nothing may connect or run.
    answer({ address: "93.184.216.34", family: 4, servername: "imap.example.com" });
    await vi.advanceTimersByTimeAsync(0);
    expect(instances).toHaveLength(0);
    expect(work).not.toHaveBeenCalled();
  });

  it("a deadline hit during connect never runs the work once connect returns", async () => {
    vi.useFakeTimers();
    let connected!: () => void;
    setup = (f) => f.connect.mockImplementation(() => new Promise<void>((r) => (connected = r)));
    const work = vi.fn(async () => 1);
    const p = withImap(account, work, { timeoutMs: 1000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1001);
    expect(((await p) as MailError).code).toBe("timeout");
    connected();
    await vi.advanceTimersByTimeAsync(0);
    expect(work).not.toHaveBeenCalled();
  });

  it("connects to the vetted address with the name as servername", async () => {
    await withImap(account, async () => 1);
    expect(resolveMailHost).toHaveBeenCalledWith("imap.example.com");
    expect(last().options).toMatchObject({
      host: "93.184.216.34",
      servername: "imap.example.com",
    });
  });

  it("a blocked host never opens a socket", async () => {
    resolveMailHost.mockRejectedValueOnce(new MailError("host_blocked", "x"));
    await expect(withImap(account, async () => 1)).rejects.toMatchObject({ code: "host_blocked" });
    expect(instances).toHaveLength(0);
  });

  it("a port outside 993/143 never opens a socket", async () => {
    await expect(withImap({ ...account, imapPort: 6379 }, async () => 1)).rejects.toMatchObject({
      code: "invalid",
    });
    expect(resolveMailHost).not.toHaveBeenCalled();
    expect(instances).toHaveLength(0);
  });

  it("verifyImap is a plain login + logout", async () => {
    await verifyImap(account);
    expect(last().connect).toHaveBeenCalled();
    expect(last().logout).toHaveBeenCalled();
  });
});

describe("listMailboxes / resolveTarget", () => {
  const gmail = listing([
    { path: "INBOX" },
    { path: "[Gmail]", flags: ["\\Noselect"] },
    { path: "[Gmail]/All Mail", specialUse: "\\All" },
    { path: "[Gmail]/Sent Mail", specialUse: "\\Sent" },
    { path: "[Gmail]/Trash", specialUse: "\\Trash" },
    { path: "[Gmail]/Spam", specialUse: "\\Junk" },
    { path: "[Gmail]/Drafts", specialUse: "\\Drafts" },
  ]);

  it("maps special use, Gmail names and \\Noselect", async () => {
    setup = (f) => f.list.mockResolvedValue(gmail);
    const boxes = await listMailboxes(account);
    expect(boxes.map((b) => [b.path, b.specialUse, b.selectable])).toEqual([
      ["INBOX", "\\Inbox", true],
      ["[Gmail]", null, false],
      ["[Gmail]/All Mail", "\\All", true],
      ["[Gmail]/Sent Mail", "\\Sent", true],
      ["[Gmail]/Trash", "\\Trash", true],
      ["[Gmail]/Spam", "\\Junk", true],
      ["[Gmail]/Drafts", "\\Drafts", true],
    ]);
  });

  it("asks for counts only when told to", async () => {
    await listMailboxes(account, { counts: true });
    expect(last().list).toHaveBeenCalledWith({ statusQuery: { messages: true, unseen: true } });
  });

  it("archive falls back from \\Archive to \\All to a folder named Archive", async () => {
    setup = (f) => f.list.mockResolvedValue(gmail);
    const boxes: MailboxInfo[] = await listMailboxes(account);
    expect(resolveTarget(boxes, "archive")).toBe("[Gmail]/All Mail");
    expect(resolveTarget(boxes, "trash")).toBe("[Gmail]/Trash");
    expect(resolveTarget(boxes, "junk")).toBe("[Gmail]/Spam");
    expect(resolveTarget(boxes, { path: "[Gmail]" })).toBeNull();

    const prefixed: MailboxInfo[] = [
      {
        path: "INBOX",
        name: "INBOX",
        delimiter: ".",
        parentPath: "",
        specialUse: "\\Inbox",
        subscribed: true,
        selectable: true,
      },
      {
        path: "INBOX.Archive",
        name: "Archive",
        delimiter: ".",
        parentPath: "INBOX",
        specialUse: null,
        subscribed: true,
        selectable: true,
      },
    ];
    expect(resolveTarget(prefixed, "archive")).toBe("INBOX.Archive");
    expect(resolveTarget(prefixed, "trash")).toBeNull();
  });
});

describe("listMessages", () => {
  const fetched = (uid: number, date: string, flags: string[] = []) => ({
    uid,
    seq: uid,
    flags: new Set(flags),
    internalDate: new Date(date),
    size: 1000,
    envelope: {
      subject: `m${uid}`,
      messageId: `<${uid}@x>`,
      date: new Date(date),
      from: [{ name: "Clara", address: "clara@example.test" }],
      to: [{ address: "alex@example.test" }],
    },
    bodyStructure: {
      type: "multipart/mixed",
      childNodes: [
        { type: "text/plain" },
        ...(uid === 3 ? [{ type: "application/pdf", disposition: "attachment" }] : []),
      ],
    },
  });

  it("returns the newest page by UID, read-only, and a cursor for the next", async () => {
    setup = (f) => {
      f.search.mockResolvedValue([5, 1, 4, 2, 3]);
      f.fetchAll.mockImplementation(async (range: string) =>
        range
          .split(",")
          .map((u) => fetched(Number(u), `2026-12-0${u}T10:00:00Z`, u === "4" ? ["\\Seen"] : [])),
      );
    };
    const page = await listMessages(account, "INBOX", { limit: 3 });
    const f = last();
    expect(f.getMailboxLock).toHaveBeenCalledWith("INBOX", { readOnly: true });
    expect(f.search).toHaveBeenCalledWith({ all: true }, { uid: true });
    expect(f.fetchAll).toHaveBeenCalledWith(
      "3,4,5",
      expect.objectContaining({ uid: true, envelope: true, flags: true, bodyStructure: true }),
      { uid: true },
    );
    expect(page.messages.map((m) => m.uid)).toEqual([5, 4, 3]);
    expect(page.nextBeforeUid).toBe(3);
    expect(page.messages[1]).toMatchObject({
      seen: true,
      subject: "m4",
      accountId: "acc-1",
      mailbox: "INBOX",
    });
    expect(page.messages[2]!.hasAttachments).toBe(true);
    expect(page.messages[0]!.hasAttachments).toBe(false);
    expect(f.lock.release).toHaveBeenCalled();
    expect(f.logout).toHaveBeenCalled();
  });

  it("pages below beforeUid and ends with a null cursor", async () => {
    setup = (f) => {
      f.search.mockResolvedValue([1, 2]);
      f.fetchAll.mockImplementation(async (range: string) =>
        range.split(",").map((u) => fetched(Number(u), "2026-12-01T10:00:00Z")),
      );
    };
    const page = await listMessages(account, "INBOX", { beforeUid: 3, limit: 3 });
    expect(last().search).toHaveBeenCalledWith({ uid: "1:2" }, { uid: true });
    expect(page.messages.map((m) => m.uid)).toEqual([2, 1]);
    expect(page.nextBeforeUid).toBeNull();
  });

  it("beforeUid 1 (or less) is the end without a connection", async () => {
    expect(await listMessages(account, "INBOX", { beforeUid: 1 })).toEqual({
      messages: [],
      nextBeforeUid: null,
    });
    expect(instances).toHaveLength(0);
  });

  it("an empty folder is an empty page", async () => {
    setup = (f) => f.search.mockResolvedValue(false);
    expect(await listMessages(account, "INBOX")).toEqual({ messages: [], nextBeforeUid: null });
    expect(last().fetchAll).not.toHaveBeenCalled();
  });
});

describe("toSummary — the attachment mark", () => {
  const summary = (childNodes: Record<string, unknown>[]) =>
    toSummary("acc-1", "INBOX", {
      uid: 1,
      seq: 1,
      bodyStructure: { type: "multipart/mixed", childNodes },
    } as unknown as Parameters<typeof toSummary>[2]);

  it("counts a named inline part with no Content-ID (Apple Mail's inline PDF)", () => {
    const named = { type: "application/pdf", disposition: "inline" };
    expect(
      summary([
        { type: "text/plain" },
        { ...named, dispositionParameters: { filename: "contrato.pdf" } },
      ]).hasAttachments,
    ).toBe(true);
  });

  it("does not count a cid image of an HTML body", () => {
    expect(
      summary([
        { type: "text/html" },
        {
          type: "image/png",
          disposition: "inline",
          id: "<logo@x>",
          dispositionParameters: { filename: "logo.png" },
        },
      ]).hasAttachments,
    ).toBe(false);
  });
});

describe("fetchMessage", () => {
  it("fetches the source by UID, read-only, and parses it", async () => {
    setup = (f) =>
      f.fetchOne.mockImplementation(async (_r: string, q: unknown) =>
        (q as { source?: boolean }).source
          ? { uid: 7, source: Buffer.from(PLAIN) }
          : { uid: 7, size: 500, flags: new Set(["\\Flagged"]) },
      );
    const m = await fetchMessage(account, "INBOX", 7);
    expect(last().getMailboxLock).toHaveBeenCalledWith("INBOX", { readOnly: true });
    for (const call of last().fetchOne.mock.calls) {
      expect(call[0]).toBe("7");
      expect(call[2]).toEqual({ uid: true });
    }
    expect(m).toMatchObject({ uid: 7, subject: "Reunião amanhã", flagged: true, seen: false });
  });

  it("null when the UID is gone", async () => {
    expect(await fetchMessage(account, "INBOX", 7)).toBeNull();
  });

  it("refuses a message over the size limit", async () => {
    setup = (f) => f.fetchOne.mockResolvedValue({ uid: 7, size: 40 * 1024 * 1024 });
    await expect(fetchMessage(account, "INBOX", 7)).rejects.toMatchObject({ code: "too_large" });
    expect(last().logout).toHaveBeenCalled();
  });
});

describe("setFlags", () => {
  it("adds and removes \\Seen and \\Flagged by UID", async () => {
    await setFlags(account, "INBOX", 42, { seen: true, flagged: false });
    const f = last();
    expect(f.getMailboxLock).toHaveBeenCalledWith("INBOX", { readOnly: false });
    expect(f.messageFlagsAdd).toHaveBeenCalledWith("42", ["\\Seen"], { uid: true });
    expect(f.messageFlagsRemove).toHaveBeenCalledWith("42", ["\\Flagged"], { uid: true });
    expect(f.lock.release).toHaveBeenCalled();
  });

  it("does nothing (no connection) when no flag is given", async () => {
    await setFlags(account, "INBOX", 42, {});
    expect(instances).toHaveLength(0);
  });
});

describe("moveMessage", () => {
  it("resolves Trash by special use and moves by UID", async () => {
    setup = (f) =>
      f.list.mockResolvedValue(
        listing([{ path: "INBOX" }, { path: "Lixo", specialUse: "\\Trash" }]),
      );
    const r = await moveMessage(account, "INBOX", 42, "trash");
    expect(last().messageMove).toHaveBeenCalledWith("42", "Lixo", { uid: true });
    expect(r).toEqual({ destination: "Lixo", uid: 900 });
  });

  it("no_folder when the account has no such folder", async () => {
    setup = (f) => f.list.mockResolvedValue(listing([{ path: "INBOX" }]));
    await expect(moveMessage(account, "INBOX", 42, "trash")).rejects.toMatchObject({
      code: "no_folder",
    });
    expect(last().messageMove).not.toHaveBeenCalled();
    expect(last().logout).toHaveBeenCalled();
  });
});

describe("appendToSent", () => {
  it("appends to the \\Sent folder with \\Seen", async () => {
    setup = (f) =>
      f.list.mockResolvedValue(
        listing([{ path: "INBOX" }, { path: "[Gmail]/Sent Mail", specialUse: "\\Sent" }]),
      );
    const raw = Buffer.from("raw message");
    expect(await appendToSent(account, raw)).toEqual({ path: "[Gmail]/Sent Mail" });
    expect(last().append).toHaveBeenCalledWith(
      "[Gmail]/Sent Mail",
      raw,
      ["\\Seen"],
      expect.any(Date),
    );
  });

  it("no_folder without a Sent folder", async () => {
    await expect(appendToSent(account, "x")).rejects.toMatchObject({ code: "no_folder" });
  });
});

describe("the real imapflow (no mock, no connection)", () => {
  it("accepts imapOptions as they are and starts disconnected", async () => {
    const real = await vi.importActual<typeof import("imapflow")>("imapflow");
    const client = new real.ImapFlow(
      imapOptions({ ...account, imapTls: false, imapPort: 143 }, target),
    );
    expect(client.usable).toBe(false);
    expect(typeof client.getMailboxLock).toBe("function");
    expect(typeof client.messageMove).toBe("function");
    client.close();
  });
});

describe("drafts (ADR-0028 D3)", () => {
  const folders = listing([
    { path: "INBOX" },
    { path: "[Gmail]/Drafts", specialUse: "\\Drafts" },
    { path: "[Gmail]/Sent Mail", specialUse: "\\Sent" },
  ]);

  it("finds the Drafts folder by special use, else by name", () => {
    const info = (l: ReturnType<typeof listing>) => l.map((m) => toMailboxInfo(m as never));
    expect(draftsPath(info(folders))).toBe("[Gmail]/Drafts");
    expect(draftsPath(info(listing([{ path: "INBOX" }, { path: "Rascunhos" }])))).toBe("Rascunhos");
    expect(draftsPath(info(listing([{ path: "INBOX" }])))).toBeNull();
  });

  it("appends with \\Draft \\Seen, then deletes the version it replaces", async () => {
    setup = (f) => {
      f.list.mockResolvedValue(folders);
      f.append.mockResolvedValue({ destination: "[Gmail]/Drafts", uid: 12 });
      f.fetchOne.mockResolvedValue({
        uid: 11,
        flags: new Set(["\\Draft", "\\Seen"]),
        headers: Buffer.from("X-Torrelume-Draft: 1\r\n\r\n"),
      });
    };
    const raw = Buffer.from("draft");
    const saved = await saveDraft(account, raw, "<d@x>", { mailbox: "[Gmail]/Drafts", uid: 11 });
    expect(saved).toEqual({ mailbox: "[Gmail]/Drafts", uid: 12, replacedOld: true });
    const f = last();
    expect(f.append).toHaveBeenCalledWith(
      "[Gmail]/Drafts",
      raw,
      ["\\Draft", "\\Seen"],
      expect.any(Date),
    );
    expect(f.messageDelete).toHaveBeenCalledWith("11", { uid: true });
    expect(f.append.mock.invocationCallOrder[0]).toBeLessThan(
      f.messageDelete.mock.invocationCallOrder[0]!,
    );
  });

  it("keeps both copies when the old one cannot be deleted, and never deletes a non-draft", async () => {
    setup = (f) => {
      f.list.mockResolvedValue(folders);
      f.append.mockResolvedValue({ destination: "[Gmail]/Drafts", uid: 12 });
      f.fetchOne.mockResolvedValue({
        uid: 11,
        flags: new Set(["\\Draft"]),
        headers: Buffer.from("X-Torrelume-Draft: 1\r\n\r\n"),
      });
      f.messageDelete.mockRejectedValue(new Error("NO"));
    };
    expect(
      await saveDraft(account, "x", "<d@x>", { mailbox: "[Gmail]/Drafts", uid: 11 }),
    ).toMatchObject({
      uid: 12,
      replacedOld: false,
    });

    setup = (f) => {
      f.list.mockResolvedValue(folders);
      f.append.mockResolvedValue({ destination: "[Gmail]/Drafts", uid: 13 });
      f.fetchOne.mockResolvedValue({ uid: 7, flags: new Set(["\\Seen"]) });
    };
    expect(await saveDraft(account, "x", "<d@x>", { mailbox: "INBOX", uid: 7 })).toMatchObject({
      replacedOld: false,
    });
    expect(last().messageDelete).not.toHaveBeenCalled();
  });

  it("keeps a draft torrelume did not write (Gmail, iPhone) beside the new copy", async () => {
    setup = (f) => {
      f.list.mockResolvedValue(folders);
      f.append.mockResolvedValue({ destination: "[Gmail]/Drafts", uid: 12 });
      f.fetchOne.mockResolvedValue({
        uid: 11,
        flags: new Set(["\\Draft"]),
        headers: Buffer.from("\r\n"),
      });
    };
    expect(
      await saveDraft(account, "x", "<d@x>", { mailbox: "[Gmail]/Drafts", uid: 11 }),
    ).toMatchObject({
      uid: 12,
      replacedOld: false,
    });
    expect(last().messageDelete).not.toHaveBeenCalled();
    expect(last().fetchOne).toHaveBeenCalledWith(
      "11",
      { flags: true, headers: ["x-torrelume-draft"] },
      { uid: true },
    );
  });

  it("finds the new UID by Message-ID when the server has no UIDPLUS", async () => {
    setup = (f) => {
      f.list.mockResolvedValue(folders);
      f.append.mockResolvedValue({ destination: "[Gmail]/Drafts" });
      f.search.mockResolvedValue([30, 31]);
    };
    expect(await saveDraft(account, "x", "<d@x>")).toEqual({
      mailbox: "[Gmail]/Drafts",
      uid: 31,
      replacedOld: false,
    });
    expect(last().search).toHaveBeenCalledWith(
      { header: { "message-id": "<d@x>" } },
      { uid: true },
    );
  });

  it("refuses an account without a Drafts folder", async () => {
    setup = (f) => f.list.mockResolvedValue(listing([{ path: "INBOX" }]));
    await expect(saveDraft(account, "x", "<d@x>")).rejects.toMatchObject({ code: "no_folder" });
  });

  it("deleteDraft deletes a \\Draft and refuses anything else", async () => {
    setup = (f) => f.fetchOne.mockResolvedValue({ uid: 11, flags: new Set(["\\Draft"]) });
    await deleteDraft(account, "[Gmail]/Drafts", 11);
    expect(last().messageDelete).toHaveBeenCalledWith("11", { uid: true });

    setup = (f) => f.fetchOne.mockResolvedValue({ uid: 42, flags: new Set(["\\Seen"]) });
    await expect(deleteDraft(account, "INBOX", 42)).rejects.toBeInstanceOf(MailError);
    expect(last().messageDelete).not.toHaveBeenCalled();
  });
});

describe("locateMessage", () => {
  it("looks in the hinted folder, then INBOX, then the archive, by Message-ID", async () => {
    setup = (f) => {
      f.list.mockResolvedValue(
        listing([
          { path: "INBOX" },
          { path: "[Gmail]/All Mail", specialUse: "\\All" },
          { path: "Clientes" },
        ]),
      );
      f.search.mockImplementation(async () =>
        f.getMailboxLock.mock.calls.at(-1)?.[0] === "[Gmail]/All Mail" ? [900] : [],
      );
    };
    expect(
      await locateMessage(account, "<m1@x.example>", { mailbox: "Clientes", uid: 42 }),
    ).toEqual({
      mailbox: "[Gmail]/All Mail",
      uid: 900,
    });
    expect(last().getMailboxLock.mock.calls.map((c) => c[0])).toEqual([
      "Clientes",
      "INBOX",
      "[Gmail]/All Mail",
    ]);
  });

  it("is null when no folder has it", async () => {
    setup = (f) => f.list.mockResolvedValue(listing([{ path: "INBOX" }]));
    expect(
      await locateMessage(account, "<gone@x.example>", { mailbox: "INBOX", uid: 1 }),
    ).toBeNull();
  });
});

describe("rules scan", () => {
  const fetched = (uid: number) => ({
    uid,
    flags: new Set<string>(),
    envelope: {
      subject: `m${uid}`,
      from: [{ name: "A", address: "a@x.example" }],
      to: [],
      messageId: `<m${uid}@x.example>`,
    },
    bodyStructure: { type: "text/plain" },
    internalDate: new Date("2026-12-10T10:00:00Z"),
    size: 10,
  });

  it("a first scan (or a changed UIDVALIDITY) looks at nothing and starts at the newest UID", async () => {
    expect(await scanInbox(account, null)).toEqual({
      uidValidity: 7,
      lastUid: 10,
      messages: [],
      restarted: true,
    });
    expect(await scanInbox(account, { uidValidity: 6, lastUid: 3 })).toMatchObject({
      lastUid: 10,
      restarted: true,
    });
    expect(last().fetchAll).not.toHaveBeenCalled();
  });

  it("then fetches only the UIDs after the cursor, oldest first", async () => {
    setup = (f) => {
      f.search.mockResolvedValue([8, 9, 10]);
      f.fetchAll.mockResolvedValue([fetched(10), fetched(9)]);
    };
    const scan = await scanInbox(account, { uidValidity: 7, lastUid: 8 });
    expect(last().search).toHaveBeenCalledWith({ uid: "9:*" }, { uid: true });
    expect(last().fetchAll.mock.calls[0]?.[0]).toBe("9,10");
    expect(scan.messages.map((m) => m.uid)).toEqual([9, 10]);
    expect(scan.lastUid).toBe(10);
  });

  it("nothing new: no search at all", async () => {
    setup = (f) => (f.mailbox = { uidValidity: BigInt(7), uidNext: 11 });
    expect(await scanInbox(account, { uidValidity: 7, lastUid: 10 })).toMatchObject({
      messages: [],
      lastUid: 10,
    });
    expect(last().search).not.toHaveBeenCalled();
  });

  it("applyInboxActions: one \\Seen for the reads, one move per folder, failures counted", async () => {
    setup = (f) =>
      f.messageMove.mockImplementation(async (_r: unknown, folder: unknown) => {
        if (folder === "Lixo?") throw new Error("NO");
        return { uidMap: new Map() };
      });
    const r = await applyInboxActions(account, [
      { uid: 1, markRead: true, moveTo: "Faturas" },
      { uid: 2, markRead: true, moveTo: "Faturas" },
      { uid: 3, markRead: false, moveTo: "Lixo?" },
    ]);
    expect(r).toEqual({ read: 2, moved: 2, failed: 1 });
    expect(last().messageFlagsAdd).toHaveBeenCalledWith("1,2", ["\\Seen"], { uid: true });
    expect(last().messageMove).toHaveBeenCalledWith("1,2", "Faturas", { uid: true });
  });
});
