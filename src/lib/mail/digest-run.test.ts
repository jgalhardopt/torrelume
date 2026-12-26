/**
 * @vitest-environment node
 *
 * ADR-0026 D3, A4 — one digest run and `POST /api/cron/mail-digest`: the cron secret,
 * the in-process lock, counts only; the run window opened and closed once per run (also when IMAP
 * fails); nothing is read before the database opens the window; headers only, even when the stored
 * setting is tampered with.
 */
import { describe, expect, it, vi, type Mock } from "vitest";

vi.mock("server-only", () => ({}));

const { handleMailDigestCron, runMailDigest } = await import("./digest-run");
type DigestDeps = import("./digest-run").DigestDeps;
type DigestStore = import("./digest-run").DigestStore;

import type { MailCredentials, MessageSummary } from "./types";

const ACC1 = "11111111-1111-4111-8111-111111111111";
const ACC2 = "22222222-2222-4222-8222-222222222222";
/** Thursday 10 Dec 2026, 08:20 Lisbon (UTC in winter): the 08:15 slot is due. */
const NOW = new Date("2026-12-10T08:20:00.000Z");
const SLOT = "2026-12-10T08:15:00.000Z";
const SECRET = "cron-secret-for-tests";

const SETTINGS = {
  enabled: true,
  account_ids: [ACC1, ACC2],
  folders: ["INBOX"],
  times: ["08:15"],
  weekdays: [1, 2, 3, 4, 5],
};

function summary(
  accountId: string,
  uid: number,
  over: Partial<MessageSummary> = {},
): MessageSummary {
  return {
    accountId,
    mailbox: "INBOX",
    uid,
    messageId: `<${uid}@x>`,
    from: [{ name: `Remetente ${uid}`, address: `r${uid}@example.com` }],
    to: [{ name: "Alex", address: "alex@example.com" }],
    subject: `Assunto ${uid}`,
    date: "2026-12-10T07:00:00.000Z",
    receivedAt: "2026-12-10T07:00:00.000Z",
    seen: false,
    flagged: false,
    hasAttachments: false,
    ...over,
  };
}

function creds(id: string): MailCredentials {
  return { id, label: id === ACC1 ? "Gmail" : "Escritório", password: "pw" } as MailCredentials;
}

type MockStore = { [K in keyof DigestStore]: Mock<DigestStore[K]> };

function fakeStore(over: Partial<DigestStore> = {}, settings: unknown = SETTINGS): MockStore {
  return {
    settings: vi.fn<DigestStore["settings"]>(over.settings ?? (async () => settings)),
    lastDone: vi.fn<DigestStore["lastDone"]>(over.lastDone ?? (async () => null)),
    begin: vi.fn<DigestStore["begin"]>(
      over.begin ?? (async () => ({ ok: true, runId: "run-1", grantId: "grant-1" })),
    ),
    use: vi.fn<DigestStore["use"]>(over.use ?? (async () => ({ ok: true }))),
    finish: vi.fn<DigestStore["finish"]>(over.finish ?? (async () => undefined)),
  };
}

function deps(store: DigestStore, over: Partial<DigestDeps> = {}): DigestDeps {
  return {
    store,
    now: () => NOW,
    credentials: vi.fn(async (id: string) => creds(id)),
    searchHeaders: vi.fn(async (account: MailCredentials) => ({
      messages: [summary(account.id, 7), summary(account.id, 6)],
      matched: 2,
    })),
    ...over,
  };
}

const request = (secret?: string) =>
  new Request("http://torrelume.test/api/cron/mail-digest", {
    method: "POST",
    headers: secret === undefined ? {} : { "X-Cron-Secret": secret },
  });

describe("runMailDigest", () => {
  it("a due slot: one window opened, each read recorded, the window closed with the digest", async () => {
    const store = fakeStore();
    const d = deps(store);
    const counts = await runMailDigest(d);

    expect(counts).toEqual({ due: 1, ran: 1, refused: 0, accounts: 2, messages: 4, failed: 0 });
    expect(store.begin).toHaveBeenCalledTimes(1);
    expect(store.begin).toHaveBeenCalledWith(new Date(SLOT), [ACC1, ACC2]);
    expect(store.use).toHaveBeenCalledWith("run-1", ACC1, "INBOX", [7, 6]);
    expect(store.use).toHaveBeenCalledWith("run-1", ACC2, "INBOX", [7, 6]);
    expect(store.finish).toHaveBeenCalledTimes(1);
    const [runId, status, reason, digest] = store.finish.mock.calls[0] as unknown as [
      string,
      string,
      string | null,
      { total: number; accounts: { label: string }[]; slot_at: string },
    ];
    expect([runId, status, reason]).toEqual(["run-1", "ok", null]);
    expect(digest.total).toBe(4);
    expect(digest.slot_at).toBe(SLOT);
    expect(digest.accounts.map((a) => a.label)).toEqual(["Gmail", "Escritório"]);
    // The day search only: header criteria, the newest 50.
    expect(d.searchHeaders).toHaveBeenCalledWith(
      expect.objectContaining({ id: ACC1 }),
      "INBOX",
      // The window starts at Wednesday 08:15; SINCE is by day, one day of slack.
      { since: new Date("2026-12-08T00:00:00.000Z") },
      50,
    );
  });

  it("after missed or failed runs, the window starts at the last digest that worked", async () => {
    // Monday's 08:15 worked; Tuesday and Wednesday were missed.
    const store = fakeStore({ lastDone: async () => new Date("2026-12-07T08:15:00.000Z") });
    const d = deps(store);
    await runMailDigest(d);
    expect(store.lastDone).toHaveBeenCalledWith(new Date(SLOT));
    expect(d.searchHeaders).toHaveBeenCalledWith(
      expect.anything(),
      "INBOX",
      { since: new Date("2026-12-06T00:00:00.000Z") },
      50,
    );
    expect(store.finish.mock.calls[0]![3]).toMatchObject({
      window_from: "2026-12-07T08:15:00.000Z",
    });
  });

  it("an unreadable history falls back to the schedule's previous slot", async () => {
    const store = fakeStore({
      lastDone: async () => {
        throw new Error("down");
      },
    });
    expect(await runMailDigest(deps(store))).toMatchObject({ ran: 1, failed: 0 });
    expect(store.finish.mock.calls[0]![3]).toMatchObject({
      window_from: "2026-12-09T08:15:00.000Z",
    });
  });

  it("nothing due (off, wrong time): no window, no read", async () => {
    for (const settings of [
      { ...SETTINGS, enabled: false },
      { ...SETTINGS, times: ["10:00"] },
    ]) {
      const store = fakeStore({}, settings);
      const d = deps(store);
      expect(await runMailDigest(d)).toMatchObject({ due: 0, ran: 0 });
      expect(store.begin).not.toHaveBeenCalled();
      expect(d.credentials).not.toHaveBeenCalled();
    }
  });

  it("the database refuses the run: the password and the mailbox are never touched", async () => {
    for (const reason of ["no_mail_key", "account_not_allowed", "already_run"]) {
      const store = fakeStore({ begin: vi.fn(async () => ({ ok: false as const, reason })) });
      const d = deps(store);
      const counts = await runMailDigest(d);
      expect(counts).toMatchObject({ due: 1, ran: 0, refused: reason === "already_run" ? 0 : 1 });
      expect(d.credentials).not.toHaveBeenCalled();
      expect(d.searchHeaders).not.toHaveBeenCalled();
      expect(store.finish).not.toHaveBeenCalled();
    }
  });

  it("a read the database refuses (account closed to Atlas mid-run) is dropped from the digest", async () => {
    const store = fakeStore({
      use: vi.fn(async (_run: string, account: string) =>
        account === ACC2 ? { ok: false, reason: "account_not_allowed" } : { ok: true },
      ),
    });
    const counts = await runMailDigest(deps(store));
    expect(counts).toMatchObject({ messages: 2, failed: 1 });
    const [, status, reason, digest] = store.finish.mock.calls[0] as unknown as [
      string,
      string,
      string,
      { total: number; accounts: { failed: boolean }[] },
    ];
    expect([status, reason, digest.total]).toEqual(["partial", "read_failed", 2]);
    expect(digest.accounts.map((a) => a.failed)).toEqual([false, true]);
  });

  it("the window closed under the run (Fechar, Parar tudo): nothing more is read", async () => {
    const store = fakeStore({
      use: vi.fn(async () => ({ ok: false, reason: "no_open_window" })),
    });
    const d = deps(store);
    const counts = await runMailDigest(d);
    // The first account's listing was refused: the second account is never opened.
    expect(d.credentials).toHaveBeenCalledTimes(1);
    expect(d.searchHeaders).toHaveBeenCalledTimes(1);
    expect(counts).toMatchObject({ ran: 1, accounts: 1, messages: 0, failed: 1 });
    expect(store.finish).toHaveBeenCalledWith("run-1", "failed", "window_closed", null);
  });

  it("IMAP failing everywhere: the run fails, keeps nothing, and the window still closes once", async () => {
    const store = fakeStore();
    const counts = await runMailDigest(
      deps(store, {
        searchHeaders: vi.fn(async () => {
          throw new Error("ECONNRESET");
        }),
      }),
    );
    expect(counts).toMatchObject({ ran: 1, failed: 2, messages: 0 });
    expect(store.finish).toHaveBeenCalledTimes(1);
    expect(store.finish).toHaveBeenCalledWith("run-1", "failed", "read_failed", null);
  });

  it("a failure after the reads still closes the window (finally)", async () => {
    const finish = vi
      .fn<DigestStore["finish"]>()
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce(undefined);
    const store = fakeStore({ finish });
    await expect(runMailDigest(deps(store))).rejects.toThrow("network");
    expect(finish).toHaveBeenCalledTimes(2);
    expect(finish.mock.calls[1]).toEqual(["run-1", "failed", "run_failed", null]);
  });

  it("headers only, even with a tampered setting and a reader that hands back a body", async () => {
    // Someone edits app_settings.mail_digest by hand to ask for content.
    const tampered = { ...SETTINGS, scope: "content", include_body: true, content: true };
    const store = fakeStore({}, tampered);
    const d = deps(store, {
      searchHeaders: vi.fn(async (account: MailCredentials) => ({
        messages: [
          {
            ...summary(account.id, 9, { snippet: "CORPO SECRETO da mensagem" }),
            ...({ text: "CORPO SECRETO", html: "<p>CORPO SECRETO</p>", source: "RAW" } as object),
          } as MessageSummary,
        ],
        matched: 1,
      })),
    });
    await runMailDigest(d);

    // The deps a run is given have one IMAP call, the header search; nothing asked for a body.
    expect(Object.keys(d).sort()).toEqual(["credentials", "now", "searchHeaders", "store"]);
    for (const call of (d.searchHeaders as ReturnType<typeof vi.fn>).mock.calls) {
      expect(Object.keys(call[2] as object)).toEqual(["since"]);
    }
    const digest = store.finish.mock.calls[0]![3];
    const json = JSON.stringify(digest);
    expect(json).not.toContain("SECRETO");
    expect(json).not.toContain("RAW");
    expect(json).not.toMatch(/"(body|text|text_fenced|html|snippet|excerpt|content|source)"\s*:/);
  });
});

describe("handleMailDigestCron", () => {
  it("refuses a missing or wrong secret before anything else", async () => {
    const make = vi.fn(() => deps(fakeStore()));
    const missing = await handleMailDigestCron({ cronSecret: SECRET, deps: make }, request());
    const wrong = await handleMailDigestCron({ cronSecret: SECRET, deps: make }, request("nope"));
    const unset = await handleMailDigestCron(
      { cronSecret: undefined, deps: make },
      request(SECRET),
    );
    expect([missing.status, wrong.status, unset.status]).toEqual([401, 401, 500]);
    expect(make).not.toHaveBeenCalled();
  });

  it("answers and logs counts only", async () => {
    const outcome = await handleMailDigestCron(
      { cronSecret: SECRET, deps: () => deps(fakeStore()), lock: { running: false } },
      request(SECRET),
    );
    expect(outcome.status).toBe(200);
    expect(outcome.body).toEqual({
      due: 1,
      ran: 1,
      refused: 0,
      accounts: 2,
      messages: 4,
      failed: 0,
    });
    expect(outcome.log).toEqual({
      route: "cron.mail-digest",
      status: 200,
      error: null,
      due: 1,
      ran: 1,
      refused: 0,
      accounts: 2,
      messages: 4,
      failed: 0,
    });
    const text = JSON.stringify(outcome);
    expect(text).not.toMatch(/Assunto|Remetente|example\.com|Gmail/);
  });

  it("one run at a time: a tick mid-run answers busy and reads nothing; the lock is released", async () => {
    const lock = { running: true };
    const make = vi.fn(() => deps(fakeStore()));
    const busy = await handleMailDigestCron(
      { cronSecret: SECRET, deps: make, lock },
      request(SECRET),
    );
    expect(busy.status).toBe(200);
    expect(busy.body).toMatchObject({ due: 0, ran: 0, busy: true });
    expect(make).not.toHaveBeenCalled();

    lock.running = false;
    const failing = await handleMailDigestCron(
      {
        cronSecret: SECRET,
        deps: () =>
          deps(
            fakeStore({
              settings: vi.fn(async () => {
                throw new Error("db down");
              }),
            }),
          ),
        lock,
      },
      request(SECRET),
    );
    expect(failing.status).toBe(500);
    expect(failing.log).toEqual({ route: "cron.mail-digest", status: 500, error: "run_failed" });
    expect(lock.running).toBe(false);
  });
});
