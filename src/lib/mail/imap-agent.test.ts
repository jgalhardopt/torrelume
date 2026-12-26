/**
 * @vitest-environment node
 *
 * ADR-0026 D5 — the read-only IMAP helpers Atlas's routes use, with imapflow mocked, and
 * the fetch queries compiled by imapflow's own command builder: a body is only ever `BODY.PEEK[]`,
 * a list row fetches no body section, and a folder is opened with EXAMINE.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { wireFetch, wireSelect } from "@/test/imap-wire";

import type { MailCredentials } from "./types";

type Fake = ReturnType<typeof makeFake>;
const instances: Fake[] = [];
let setup: (f: Fake) => void = () => {};

function makeFake() {
  return {
    usable: true,
    on: vi.fn(),
    connect: vi.fn(async () => {}),
    logout: vi.fn(async () => {}),
    close: vi.fn(),
    getMailboxLock: vi.fn(async (path: string, _opts?: unknown) => ({ path, release: vi.fn() })),
    search: vi.fn(async (_q: unknown, _o?: unknown): Promise<number[] | false> => []),
    fetchAll: vi.fn(async (_r: string, _q: unknown, _o?: unknown): Promise<unknown[]> => []),
    fetchOne: vi.fn(async (_r: string, _q: unknown, _o?: unknown): Promise<unknown> => false),
    messageFlagsAdd: vi.fn(),
    messageFlagsRemove: vi.fn(),
    messageMove: vi.fn(),
    messageDelete: vi.fn(),
    append: vi.fn(),
  };
}

vi.mock("./net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./net")>()),
  resolveMailHost: vi.fn(async (host: string) => ({
    address: "93.184.216.34",
    family: 4,
    servername: host,
  })),
}));

vi.mock("imapflow", () => ({
  ImapFlow: vi.fn(function () {
    const f = makeFake();
    instances.push(f);
    setup(f);
    return f;
  }),
}));

const { SOURCE_FETCH, SUMMARY_FETCH, fetchSummary, headerSearchQuery, searchMessages } =
  await import("./imap");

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

const row = (uid: number) => ({
  uid,
  flags: new Set<string>(),
  envelope: { subject: `S${uid}`, from: [], to: [] },
  bodyStructure: { type: "text/plain" },
  internalDate: new Date("2026-12-09T09:00:00Z"),
  size: 10,
});

beforeEach(() => {
  instances.length = 0;
  setup = () => {};
});

describe("the queries on the wire (imapflow's own FETCH builder)", () => {
  it("a message body is fetched as BODY.PEEK[], which never sets \\Seen", async () => {
    expect(await wireFetch(SOURCE_FETCH)).toBe("A1 UID FETCH 42 (UID BODY.PEEK[])");
  });

  it("a list row asks for no body section at all", async () => {
    const line = await wireFetch(SUMMARY_FETCH);
    expect(line).toBe(
      "A1 UID FETCH 42 (UID FLAGS BODYSTRUCTURE ENVELOPE INTERNALDATE RFC822.SIZE)",
    );
    expect(line).not.toMatch(/BODY\[|BODY\.PEEK/);
  });

  it("read-only opens a folder with EXAMINE, not SELECT", async () => {
    expect(await wireSelect("INBOX", { readOnly: true })).toBe("A1 EXAMINE INBOX");
    expect(await wireSelect("INBOX", {})).toBe("A1 SELECT INBOX");
  });
});

describe("headerSearchQuery", () => {
  it("maps header criteria and nothing else; no criteria is ALL", () => {
    expect(headerSearchQuery({})).toEqual({ all: true });
    expect(
      headerSearchQuery({
        from: "contas",
        to: "owner",
        subject: "fatura",
        since: new Date("2026-12-01T00:00:00Z"),
        before: new Date("2026-12-10T00:00:00Z"),
        unseen: true,
        flagged: false,
      }),
    ).toEqual({
      from: "contas",
      to: "owner",
      subject: "fatura",
      since: new Date("2026-12-01T00:00:00Z"),
      before: new Date("2026-12-10T00:00:00Z"),
      seen: false,
      flagged: false,
    });
  });
});

describe("searchMessages", () => {
  it("newest `limit` matches, read-only, list fields only, no writes", async () => {
    setup = (f) => {
      f.search.mockResolvedValue([4, 1, 9, 7]);
      f.fetchAll.mockImplementation(async (range: string) =>
        range.split(",").map((u) => row(Number(u))),
      );
    };
    const result = await searchMessages(account, "INBOX", { subject: "x" }, 2);
    expect(result.matched).toBe(4);
    expect(result.messages.map((m) => m.uid)).toEqual([9, 7]);
    const f = instances[0]!;
    expect(f.getMailboxLock).toHaveBeenCalledWith("INBOX", { readOnly: true });
    expect(f.search).toHaveBeenCalledWith({ subject: "x" }, { uid: true });
    expect(f.fetchAll).toHaveBeenCalledWith("7,9", SUMMARY_FETCH, { uid: true });
    for (const write of [
      f.messageFlagsAdd,
      f.messageFlagsRemove,
      f.messageMove,
      f.messageDelete,
      f.append,
    ]) {
      expect(write).not.toHaveBeenCalled();
    }
    expect(f.logout).toHaveBeenCalled();
  });

  it("no match: no fetch", async () => {
    setup = (f) => f.search.mockResolvedValue(false);
    expect(await searchMessages(account, "INBOX", {}, 5)).toEqual({ messages: [], matched: 0 });
    expect(instances[0]!.fetchAll).not.toHaveBeenCalled();
  });
});

describe("fetchSummary", () => {
  it("one list row by UID, read-only; null when gone", async () => {
    setup = (f) => f.fetchOne.mockResolvedValueOnce(row(5));
    const found = await fetchSummary(account, "Arquivo", 5);
    expect(found).toMatchObject({ uid: 5, mailbox: "Arquivo", subject: "S5" });
    expect(instances[0]!.getMailboxLock).toHaveBeenCalledWith("Arquivo", { readOnly: true });
    expect(instances[0]!.fetchOne).toHaveBeenCalledWith("5", SUMMARY_FETCH, { uid: true });
    setup = () => {};
    expect(await fetchSummary(account, "INBOX", 6)).toBeNull();
  });
});
