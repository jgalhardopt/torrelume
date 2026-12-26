/**
 * @vitest-environment node
 *
 * `POST /api/agent/mail/drafts` (`mail_draft_save`, docs/02 §4 addendum "Mail",
 * ADR-0026 D9 and A5): the real route file and handler, the real header fetch, MIME build and
 * APPEND of src/lib/mail/agent-draft.ts over a mocked `imapflow` (no socket ever opens), and an
 * in-memory `mail_draft_use` that answers like migration 114 + part a's `mail_grant_use` (whose SQL
 * is covered by pgTAP 118-mail-draft-use and 106-mail-grants).
 *
 * Every save asserts the IMAP side: the parent opened read-only (EXAMINE) and fetched as ENVELOPE +
 * `BODY.PEEK[HEADER.FIELDS (REFERENCES)]` (compiled by imapflow itself), one APPEND to Drafts with
 * `\Draft`, and no flag, move, copy or delete, ever; and that nothing is sent (no SMTP transport).
 */
import nodemailer from "nodemailer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentDeps } from "@/lib/agent-api/http";
import type { MailDraftUseInput, MailDraftUseResult } from "@/lib/agent-api/mail-draft";
import type { MailGate } from "@/lib/agent-api/mail-gate";
import { createMemoryAgentRepository } from "@/lib/agent-api/memory-repository";
import { hashApiKey } from "@/lib/crypto/hash";
import { generateApiKey } from "@/lib/crypto/tokens";
import type { MailCredentials } from "@/lib/mail/types";
import { wireFetch, wireSelect } from "@/test/imap-wire";

/* ---------------------------------------------------------------- imapflow, mocked ---------- */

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
    list: vi.fn(async (): Promise<unknown[]> => MAILBOXES),
    getMailboxLock: vi.fn(async (path: string, _opts?: unknown) => ({ path, release: vi.fn() })),
    search: vi.fn(async (_q: unknown, _o?: unknown): Promise<number[] | false> => []),
    fetchAll: vi.fn(async (_r: string, _q: unknown, _o?: unknown): Promise<unknown[]> => []),
    fetchOne: vi.fn(async (_r: string, _q: unknown, _o?: unknown): Promise<unknown> => PARENT),
    // Every write imapflow offers. Only `append` may be called, once, by a draft.
    messageFlagsAdd: vi.fn(async () => true),
    messageFlagsRemove: vi.fn(async () => true),
    messageFlagsSet: vi.fn(async () => true),
    messageMove: vi.fn(async () => true),
    messageCopy: vi.fn(async () => true),
    messageDelete: vi.fn(async () => true),
    append: vi.fn(
      async (_path: string, _raw: Buffer, _flags: string[], _date: Date): Promise<unknown> => ({
        destination: "[Gmail]/Rascunhos",
        uid: 501,
      }),
    ),
    mailboxOpen: vi.fn(async () => ({})),
  };
}

vi.mock("imapflow", () => ({
  ImapFlow: vi.fn(function () {
    const f = makeFake();
    instances.push(f);
    setup(f);
    return f;
  }),
}));

vi.mock("@/lib/mail/net", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/mail/net")>()),
  resolveMailHost: vi.fn(async (host: string) => ({
    address: "93.184.216.34",
    family: 4,
    servername: host,
  })),
}));

const draftLib = await import("@/lib/mail/agent-draft");

/* ---------------------------------------------------------------- the route ----------------- */

const state = vi.hoisted(() => ({ deps: null as AgentDeps | null }));
vi.mock("@/lib/agent-api/deps", () => ({
  createAgentDeps: (): AgentDeps => {
    if (!state.deps) throw new Error("test deps not set");
    return state.deps;
  },
}));

const draftsRoute = await import("./route");

/* ---------------------------------------------------------------- fixtures ------------------ */

const NOW = new Date("2026-12-10T10:00:00.000Z");
const ATLAS_KEY = generateApiKey();
const WORKER_KEY = generateApiKey();
const ATLAS_KEY_ID = "44444444-4444-4444-8444-444444444441";
const WORKER_KEY_ID = "44444444-4444-4444-8444-444444444442";
const GMAIL = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const NOT_ALLOWED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";

const account: MailCredentials = {
  id: GMAIL,
  label: "Gmail pessoal",
  email: "alex@example.test",
  imapHost: "imap.gmail.com",
  imapPort: 993,
  imapTls: true,
  smtpHost: "smtp.gmail.com",
  smtpPort: 465,
  smtpTls: true,
  username: "alex@example.test",
  appendSent: true,
  sortOrder: 0,
  hasPassword: true,
  signatureHtml: "<p>Zoë Morgan<br>Example Studio</p>",
  fromName: "Zoë Morgan",
  password: "secret-pw",
};

const MAILBOXES = [
  { path: "INBOX", name: "INBOX", delimiter: "/", flags: new Set<string>(), subscribed: true },
  {
    path: "[Gmail]/Rascunhos",
    name: "Rascunhos",
    delimiter: "/",
    flags: new Set<string>(),
    specialUse: "\\Drafts",
    subscribed: true,
  },
];

/** What imapflow hands back for PARENT_FETCH: envelope + the References header block. */
const PARENT = {
  uid: 7,
  envelope: {
    messageId: "<m7@example.test>",
    inReplyTo: "<m6@example.test>",
    from: [{ name: "Contabilista", address: "contas@example.test" }],
    replyTo: [{ name: "Contas", address: "faturas@example.test" }],
    to: [{ name: "Alex", address: "alex@example.test" }],
    cc: [{ name: "Tomas", address: "tomas@example.test" }],
    subject: "RE: Fatura de novembro",
    date: new Date("2026-12-09T09:00:00Z"),
  },
  headers: Buffer.from("References: <m5@example.test>\r\n <m6@example.test>\r\n\r\n"),
};

/* ---------------------------------------------------------------- mail_draft_use, in memory -- */

interface FakeGrant {
  id: string;
  keyId: string;
  accountIds: string[];
  scope: "headers" | "content";
  decidedVia: "web" | "telegram_torrelume" | "schedule";
  status: "open" | "closed";
  expiresAt: string;
  draftsSaved: number;
}

interface FakeUse {
  at: string;
  grantId: string | null;
  keyId: string | null;
  accountId: string | null;
  action: "list" | "body" | "draft";
  folder: string | null;
  uids: number[] | null;
  outcome: "allowed" | "refused";
  reason: string | null;
  draftMessageId: string | null;
}

let grants: FakeGrant[];
let uses: FakeUse[];
let allowed: Set<string>;
let mailKeys: Map<string, string>;
let draftKeys: Set<string>;
let knownKeys: Map<string, string>;
let credentials: ReturnType<typeof vi.fn<(id: string) => Promise<MailCredentials>>>;
let draftUse: ReturnType<typeof vi.fn<(input: MailDraftUseInput) => Promise<MailDraftUseResult>>>;

/** Mirrors mail_draft_use (migration 114) over mail_grant_use (102 §13): same order, same reasons. */
function useLikeTheRpc(input: MailDraftUseInput): MailDraftUseResult {
  const keyId = knownKeys.get(input.keyHash) ?? null;
  const at = NOW.toISOString();
  const isMailKey = keyId !== null && [...mailKeys.values()].includes(keyId);
  const live = (g: FakeGrant) =>
    g.keyId === keyId &&
    g.status === "open" &&
    g.expiresAt > at &&
    g.accountIds.includes(input.accountId);
  let reason: string | null = null;
  let grant: FakeGrant | undefined;

  // 114: the window the draft would be charged to must hold a `body` read of that UID and folder.
  const recent = uses.filter(
    (u) => u.keyId === keyId && u.at > new Date(NOW.getTime() - 60_000).toISOString(),
  ).length;
  if (isMailKey && draftKeys.has(keyId!) && allowed.has(input.accountId) && recent < 10) {
    const target = grants
      .filter((g) => live(g) && g.scope === "content" && g.decidedVia !== "schedule")
      .filter((g) => g.draftsSaved + 1 <= 10)
      .sort((a, b) => b.expiresAt.localeCompare(a.expiresAt))[0];
    if (
      target &&
      !uses.some(
        (u) =>
          u.grantId === target.id &&
          u.keyId === keyId &&
          u.accountId === input.accountId &&
          u.action === "body" &&
          u.outcome === "allowed" &&
          u.folder === input.folder &&
          (u.uids ?? []).includes(input.replyUid),
      )
    ) {
      reason = "reply_not_read";
      grant = target;
    }
  }

  // 102: everything else.
  if (reason === null) {
    if (keyId === null) reason = "unknown_key";
    else if (!isMailKey) reason = "not_mail_key";
    else if (!draftKeys.has(keyId)) reason = "no_draft_scope";
    else if (!allowed.has(input.accountId)) reason = "account_not_allowed";
    else if (recent >= 10) reason = "rate_limited";
    else {
      const open = grants.filter(live);
      grant = open.find(
        (g) => g.scope === "content" && g.decidedVia !== "schedule" && g.draftsSaved + 1 <= 10,
      );
      if (!grant) {
        reason =
          open.length === 0
            ? "no_open_window"
            : !open.some((g) => g.scope === "content")
              ? "scope_headers_only"
              : "window_limit_reached";
      } else {
        grant.draftsSaved += 1;
      }
    }
  }

  uses.push({
    at,
    grantId: grant?.id ?? null,
    keyId,
    accountId: input.accountId,
    action: "draft",
    folder: input.folder,
    uids: [input.replyUid],
    outcome: reason === null ? "allowed" : "refused",
    reason,
    draftMessageId: input.draftMessageId,
  });
  if (reason !== null || !grant) return { ok: false, reason: reason ?? "no_open_window" };
  return {
    ok: true,
    grant_id: grant.id,
    scope: grant.scope,
    expires_at: grant.expiresAt,
    drafts_left: 10 - grant.draftsSaved,
  };
}

function openWindow(
  scope: "headers" | "content",
  opts: { draftsSaved?: number; decidedVia?: FakeGrant["decidedVia"]; minutesLeft?: number } = {},
): FakeGrant {
  const g: FakeGrant = {
    id: `88888888-8888-4888-8888-${String(grants.length + 1).padStart(12, "0")}`,
    keyId: ATLAS_KEY_ID,
    accountIds: [GMAIL],
    scope,
    decidedVia: opts.decidedVia ?? "web",
    status: "open",
    expiresAt: new Date(NOW.getTime() + (opts.minutesLeft ?? 30) * 60_000).toISOString(),
    draftsSaved: opts.draftsSaved ?? 0,
  };
  grants.push(g);
  return g;
}

/** Part b's mail_get with content=1 left this row: Atlas read the text of `uid` in `grant`. */
function readInWindow(
  grant: FakeGrant,
  uid: number,
  folder = "INBOX",
  action: "body" | "list" = "body",
) {
  uses.push({
    at: new Date(NOW.getTime() - 5 * 60_000).toISOString(),
    grantId: grant.id,
    keyId: ATLAS_KEY_ID,
    accountId: GMAIL,
    action,
    folder,
    uids: [uid],
    outcome: "allowed",
    reason: null,
    draftMessageId: null,
  });
}

const draftRows = () => uses.filter((u) => u.action === "draft");

/* ---------------------------------------------------------------- requests ------------------ */

function post(body: unknown, key: string | null = ATLAS_KEY): Request {
  const headers = new Headers({ "content-type": "application/json" });
  if (key !== null) headers.set("authorization", `Bearer ${key}`);
  return new Request("http://localhost/api/agent/mail/drafts", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const save = (body: unknown, key?: string | null) => draftsRoute.POST(post(body, key));

const VALID = {
  account_id: GMAIL,
  in_reply_to_uid: 7,
  text: "Olá,\n\nRecebi a fatura, obrigado. Pago amanhã.\n\nCumprimentos",
};

const errorOf = async (response: Response) =>
  ((await response.json()) as { error: { code: string; details?: { reason?: string } } }).error;

function expectNoImap() {
  expect(instances).toHaveLength(0);
}

/** Never a flag, move, copy or delete on any connection; the only write is at most one APPEND. */
async function expectNoTouch() {
  for (const f of instances) {
    for (const call of f.getMailboxLock.mock.calls) {
      expect(call[1]).toEqual({ readOnly: true });
      expect(await wireSelect(call[0], call[1] as Record<string, unknown>)).toMatch(/ EXAMINE /);
    }
    expect(f.messageFlagsAdd).not.toHaveBeenCalled();
    expect(f.messageFlagsRemove).not.toHaveBeenCalled();
    expect(f.messageFlagsSet).not.toHaveBeenCalled();
    expect(f.messageMove).not.toHaveBeenCalled();
    expect(f.messageCopy).not.toHaveBeenCalled();
    expect(f.messageDelete).not.toHaveBeenCalled();
    expect(f.mailboxOpen).not.toHaveBeenCalled();
    expect(f.search).not.toHaveBeenCalled();
    for (const query of f.fetchOne.mock.calls.map((c) => c[1]) as Record<string, unknown>[]) {
      const line = await wireFetch(query);
      expect(line).not.toMatch(/BODY\[|RFC822(?!\.SIZE)|BINARY\[/);
    }
  }
}

let logs: string[];
let transport: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  instances.length = 0;
  setup = () => {};
  grants = [];
  uses = [];
  allowed = new Set([GMAIL]);
  knownKeys = new Map([
    [hashApiKey(ATLAS_KEY), ATLAS_KEY_ID],
    [hashApiKey(WORKER_KEY), WORKER_KEY_ID],
  ]);
  mailKeys = new Map([[hashApiKey(ATLAS_KEY), ATLAS_KEY_ID]]);
  draftKeys = new Set([ATLAS_KEY_ID]);
  credentials = vi.fn(async (id: string) => ({ ...account, id }));
  draftUse = vi.fn(async (input: MailDraftUseInput) => useLikeTheRpc(input));
  state.deps = {
    repo: createMemoryAgentRepository({ agents: [], projects: [], tasks: [] }),
    now: () => NOW,
    lookupApiKey: (hash) => {
      const id = knownKeys.get(hash);
      if (!id) return null;
      return {
        id,
        name: id === ATLAS_KEY_ID ? "atlas" : "hermes:dev",
        scopes:
          id === ATLAS_KEY_ID
            ? ["agent:read", "agent:act", "ingest", "mail:read", "mail:draft"]
            : ["agent:read"],
        revoked_at: null,
        suspended_at: null,
        agent_id: null,
      };
    },
    mail: {
      // The read routes' gate is never consulted by a draft.
      gate: new Proxy({} as MailGate, {
        get: () => () => {
          throw new Error("the read gate must not be used by a draft");
        },
      }),
      credentials,
      imap: {
        search: vi.fn(),
        summary: vi.fn(),
        message: vi.fn(),
      },
      draft: {
        use: draftUse,
        parent: draftLib.fetchReplyParent,
        build: draftLib.buildAtlasDraft,
        append: draftLib.appendAtlasDraft,
      },
    },
  };
  transport = vi.spyOn(nodemailer, "createTransport");
  logs = [];
  vi.spyOn(console, "info").mockImplementation((line: unknown) => void logs.push(String(line)));
  vi.spyOn(console, "warn").mockImplementation((line: unknown) => void logs.push(String(line)));
  vi.spyOn(console, "error").mockImplementation((line: unknown) => void logs.push(String(line)));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/* ================================================================ valid ===================== */

describe("POST /api/agent/mail/drafts (mail_draft_save)", () => {
  it("201: a plain-text reply APPENDed to Drafts with \\Draft, threaded on the message read, never sent", async () => {
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://torrelume.example.com");
    const window = openWindow("content", { draftsSaved: 2 });
    readInWindow(window, 7);
    const response = await save(VALID);
    expect(response.status).toBe(201);
    const body = (await response.json()) as {
      notice: string;
      draft: Record<string, unknown> & { message_id: string };
      window: { grant_id: string; drafts_left: number };
      message: string;
    };
    expect(body.draft).toMatchObject({
      account_id: GMAIL,
      folder: "[Gmail]/Rascunhos",
      uid: 501,
      in_reply_to_uid: 7,
      // Reply-To wins over From; the account's own address is never a recipient.
      to: ["faturas@example.test"],
      cc: [],
      subject: "Re: Fatura de novembro",
      text_chars: VALID.text.length,
    });
    expect(body.draft.message_id).toMatch(/^<[0-9a-f-]{36}\.atlas@torrelume\.example\.com>$/);
    expect(body.window).toEqual({
      grant_id: window.id,
      expires_at: window.expiresAt,
      drafts_left: 7,
    });
    expect(body.message).toMatch(/Nothing was sent/);

    // One audit row, allowed, with the window, the replied UID and the draft's Message-ID.
    expect(draftRows()).toEqual([
      expect.objectContaining({
        outcome: "allowed",
        grantId: window.id,
        uids: [7],
        folder: "INBOX",
        draftMessageId: body.draft.message_id,
      }),
    ]);
    // The window decided before Vault and IMAP.
    expect(draftUse.mock.invocationCallOrder[0]!).toBeLessThan(
      credentials.mock.invocationCallOrder[0]!,
    );

    // IMAP: one read-only header fetch of the parent, then one APPEND; nothing else, nothing sent.
    expect(instances).toHaveLength(2);
    const [reader, writer] = instances as [Fake, Fake];
    expect(reader.fetchOne).toHaveBeenCalledTimes(1);
    const [range, query, options] = reader.fetchOne.mock.calls[0]!;
    expect(range).toBe("7");
    expect(options).toEqual({ uid: true });
    expect(await wireFetch(query as Record<string, unknown>, "7")).toBe(
      "A1 UID FETCH 7 (UID ENVELOPE BODY.PEEK[HEADER.FIELDS (references)])",
    );
    expect(reader.append).not.toHaveBeenCalled();
    expect(writer.fetchOne).not.toHaveBeenCalled();
    expect(writer.getMailboxLock).not.toHaveBeenCalled();
    expect(writer.append).toHaveBeenCalledTimes(1);
    const [path, raw, flags] = writer.append.mock.calls[0]!;
    expect(path).toBe("[Gmail]/Rascunhos");
    expect(flags).toEqual(["\\Draft", "\\Seen"]);
    await expectNoTouch();
    expect(transport).not.toHaveBeenCalled();

    // The message itself: plain text, threaded, marked as Atlas's, signed, no Bcc.
    const mime = raw.toString("utf8");
    // CRLF only: no bare LF anywhere in the APPEND literal.
    expect(mime).not.toMatch(/[^\r]\n/);
    const unfolded = mime.replace(/\r\n[ \t]+/g, " ");
    expect(unfolded).toMatch(/^Message-ID: <[0-9a-f-]{36}\.atlas@torrelume\.example\.com>$/m);
    expect(unfolded).toContain(`Message-ID: ${body.draft.message_id}`);
    expect(mime).toMatch(/^In-Reply-To: <m7@example\.test>$/m);
    expect(mime).toMatch(/^References: <m5@example\.test> <m6@example\.test> <m7@example\.test>$/m);
    expect(mime).toMatch(/^X-Torrelume-Draft: 1$/m);
    expect(mime).toMatch(/^X-Torrelume-Draft-By: atlas$/m);
    expect(mime).toMatch(/^To: faturas@example\.test$/m);
    expect(mime).toMatch(/^From: =\?UTF-8\?Q\?Zo=C3=AB_Morgan\?= <alex@example\.test>$/m);
    expect(mime).toMatch(/^Content-Type: text\/plain/m);
    expect(mime).not.toMatch(/text\/html|^Bcc:|^Cc:/m);
    expect(mime).toContain(
      "Pago amanh=C3=A3.\r\n\r\nCumprimentos\r\n\r\n--=20\r\nZo=C3=AB Morgan\r\nExample Studio",
    );
    // No address, subject or text in the logs.
    expect(logs.join("\n")).not.toMatch(/contas@|faturas@|Fatura|Recebi/);
  });

  it("reply_all copies the parent's To and Cc, minus Alex's own address; To/Cc/subject may be replaced", async () => {
    readInWindow(openWindow("content"), 7);
    const all = await save({ ...VALID, reply_all: true });
    expect(all.status).toBe(201);
    const first = (await all.json()) as { draft: { to: string[]; cc: string[] }; message: string };
    expect(first.draft).toMatchObject({
      to: ["faturas@example.test"],
      cc: ["tomas@example.test"],
      outside_thread: [],
    });
    expect(first.message).not.toMatch(/Not on the original message/);

    instances.length = 0;
    const own = await save({
      ...VALID,
      to: ["tomas@example.test"],
      cc: ["clara@example.test"],
      subject: "Fatura paga",
    });
    expect(own.status).toBe(201);
    const second = (await own.json()) as {
      draft: { to: string[]; cc: string[]; subject: string };
      message: string;
    };
    expect(second.message).toContain("Not on the original message: clara@example.test. Tell Alex");
    expect(second.draft).toMatchObject({
      outside_thread: ["clara@example.test"],
      to: ["tomas@example.test"],
      cc: ["clara@example.test"],
      subject: "Fatura paga",
    });
    const mime = (instances[1]!.append.mock.calls[0]![1] as Buffer).toString("utf8");
    expect(mime).toMatch(/^Subject: Fatura paga$/m);
    expect(mime).toMatch(/^In-Reply-To: <m7@example\.test>$/m);
  });

  /* ============================================================== refusals ================== */

  it("401 without a key or with an unknown one: no gate call, no IMAP", async () => {
    expect((await save(VALID, null)).status).toBe(401);
    expect((await save(VALID, generateApiKey())).status).toBe(401);
    expect(draftUse).not.toHaveBeenCalled();
    expect(credentials).not.toHaveBeenCalled();
    expectNoImap();
  });

  it("422 on invalid input (Bcc, HTML, a header, a bad address, a two-line subject, no text, UID 0): no gate call, no IMAP", async () => {
    readInWindow(openWindow("content"), 7);
    const bad: unknown[] = [
      { ...VALID, bcc: ["x@example.test"] },
      { ...VALID, html: "<p>olá</p>" },
      { ...VALID, headers: { "X-Evil": "1" } },
      { ...VALID, to: ["a@example.test, b@example.test"] },
      { ...VALID, to: ["Clara <clara@example.test>"] },
      { ...VALID, to: [] },
      { ...VALID, subject: "Olá\r\nBcc: x@example.test" },
      { ...VALID, text: "" },
      { ...VALID, text: "\u0000\u0007  " },
      { ...VALID, text: "x".repeat(20_001) },
      { ...VALID, in_reply_to_uid: 0 },
      { ...VALID, account_id: "gmail" },
      { account_id: GMAIL, text: "sem uid" },
    ];
    for (const body of bad) {
      const response = await save(body);
      expect(response.status, JSON.stringify(body).slice(0, 80)).toBe(422);
    }
    expect((await save("{not json")).status).toBe(400);
    expect(draftUse).not.toHaveBeenCalled();
    expectNoImap();
  });

  it("strips control characters from the text and keeps its line breaks", async () => {
    readInWindow(openWindow("content"), 7);
    const response = await save({ ...VALID, text: "Linha 1\r\nLinha\u0007 2\u2028" });
    expect(response.status).toBe(201);
    const mime = (instances[1]!.append.mock.calls[0]![1] as Buffer).toString("utf8");
    expect(mime).toContain("Linha 1\r\nLinha 2\r\n");
  });

  it("403 not_mail_key for any other key (a worker): one refused row, no Vault, no IMAP", async () => {
    readInWindow(openWindow("content"), 7);
    const response = await save(VALID, WORKER_KEY);
    expect(response.status).toBe(403);
    expect((await errorOf(response)).details?.reason).toBe("not_mail_key");
    expect(draftRows()).toEqual([
      expect.objectContaining({ keyId: WORKER_KEY_ID, outcome: "refused", reason: "not_mail_key" }),
    ]);
    expect(credentials).not.toHaveBeenCalled();
    expectNoImap();
  });

  it("403 no_draft_scope when Atlas's key has mail:read only", async () => {
    draftKeys.clear();
    readInWindow(openWindow("content"), 7);
    const response = await save(VALID);
    expect(response.status).toBe(403);
    expect((await errorOf(response)).details?.reason).toBe("no_draft_scope");
    expectNoImap();
  });

  it("403 no_open_window with no window, an expired one, or one on another account", async () => {
    let response = await save(VALID);
    expect(response.status).toBe(403);
    expect((await errorOf(response)).details?.reason).toBe("no_open_window");

    const expired = openWindow("content", { minutesLeft: -1 });
    readInWindow(expired, 7);
    response = await save(VALID);
    expect((await errorOf(response)).details?.reason).toBe("no_open_window");

    allowed.add(NOT_ALLOWED);
    response = await save({ ...VALID, account_id: NOT_ALLOWED });
    expect((await errorOf(response)).details?.reason).toBe("no_open_window");
    expect(draftRows()).toHaveLength(3);
    expect(draftRows().every((u) => u.outcome === "refused")).toBe(true);
    expectNoImap();
  });

  it("403 account_not_allowed for an account Alex never opened to Atlas", async () => {
    const response = await save({ ...VALID, account_id: NOT_ALLOWED });
    expect(response.status).toBe(403);
    expect((await errorOf(response)).details?.reason).toBe("account_not_allowed");
    expectNoImap();
  });

  it("403 scope_headers_only on a headers window: refused, nothing read or written", async () => {
    const window = openWindow("headers");
    readInWindow(window, 7, "INBOX", "list");
    const response = await save(VALID);
    expect(response.status).toBe(403);
    const error = await errorOf(response);
    expect(error.details?.reason).toBe("scope_headers_only");
    expect(window.draftsSaved).toBe(0);
    expectNoImap();
  });

  it("403 on a schedule window, even with the text read in it", async () => {
    readInWindow(openWindow("content", { decidedVia: "schedule" }), 7);
    const response = await save(VALID);
    expect(response.status).toBe(403);
    expectNoImap();
  });

  it("the tenth draft of a window is allowed, the eleventh refused (window_limit_reached)", async () => {
    const window = openWindow("content", { draftsSaved: 9 });
    readInWindow(window, 7);
    const tenth = await save(VALID);
    expect(tenth.status).toBe(201);
    expect(((await tenth.json()) as { window: { drafts_left: number } }).window.drafts_left).toBe(
      0,
    );
    instances.length = 0;

    const eleventh = await save(VALID);
    expect(eleventh.status).toBe(403);
    const error = await errorOf(eleventh);
    expect(error.details?.reason).toBe("window_limit_reached");
    expect(JSON.stringify(error)).toMatch(/10 drafts per window/);
    expect(window.draftsSaved).toBe(10);
    expectNoImap();
  });

  it("403 reply_not_read: a UID Atlas did not read in this window (unread, headers only, other folder, a closed window)", async () => {
    const closed = openWindow("content");
    readInWindow(closed, 7);
    closed.status = "closed";
    const window = openWindow("content");
    readInWindow(window, 8, "INBOX", "list"); // headers seen, text not read
    readInWindow(window, 9, "Arquivo"); // read, but in another folder

    for (const uid of [7, 8, 9, 10]) {
      const response = await save({ ...VALID, in_reply_to_uid: uid });
      expect(response.status, `uid ${uid}`).toBe(403);
      const error = await errorOf(response);
      expect(error.details?.reason).toBe("reply_not_read");
      expect(error.code).toBe("forbidden");
    }
    expect(draftRows()).toHaveLength(4);
    expect(draftRows().every((u) => u.outcome === "refused" && u.grantId === window.id)).toBe(true);
    expect(window.draftsSaved).toBe(0);
    expect(credentials).not.toHaveBeenCalled();
    expectNoImap();
  });

  it("429 rate_limited after 10 calls in a minute, also for a UID not read (no unlimited refused rows)", async () => {
    const window = openWindow("content");
    readInWindow(window, 7);
    for (let i = 0; i < 10; i += 1) {
      uses.push({ ...uses[0]!, at: NOW.toISOString(), action: "list" });
    }
    for (const uid of [7, 99]) {
      const response = await save({ ...VALID, in_reply_to_uid: uid });
      expect(response.status).toBe(429);
      expect((await errorOf(response)).details?.reason).toBe("rate_limited");
    }
    expectNoImap();
  });

  it("drops parent addresses the builder would refuse instead of failing after the count", async () => {
    readInWindow(openWindow("content"), 7);
    setup = (f) =>
      f.fetchOne.mockResolvedValue({
        ...PARENT,
        envelope: {
          ...PARENT.envelope,
          replyTo: [],
          from: [{ name: "root", address: "root@localhost" }],
          to: [{ name: "", address: "alex@example.test" }],
          cc: [
            { name: "", address: "tomas@example.test" },
            { name: "", address: "undisclosed-recipients:;" },
          ],
        },
      });
    const response = await save({ ...VALID, reply_all: true });
    expect(response.status).toBe(201);
    const body = (await response.json()) as { draft: { to: string[]; cc: string[] } };
    expect(body.draft.to).toEqual([]);
    expect(body.draft.cc).toEqual(["tomas@example.test"]);
  });

  /* ============================================================== failures after the gate === */

  it("404 when the message is gone (the draft still counted, nothing appended)", async () => {
    const window = openWindow("content");
    readInWindow(window, 7);
    setup = (f) => f.fetchOne.mockResolvedValue(false);
    const response = await save(VALID);
    expect(response.status).toBe(404);
    expect(window.draftsSaved).toBe(1);
    expect(instances).toHaveLength(1);
    expect(instances[0]!.append).not.toHaveBeenCalled();
  });

  it("a mail server failure on APPEND is a fixed 500, no server text or account label; the draft counted", async () => {
    const window = openWindow("content");
    readInWindow(window, 7);
    setup = (f) =>
      f.append.mockRejectedValue(new Error("NO [OVERQUOTA] imap.gmail.com: Gmail pessoal is full"));
    const response = await save(VALID);
    expect(response.status).toBe(500);
    const text = JSON.stringify(await response.json());
    expect(text).not.toMatch(/Gmail pessoal|OVERQUOTA|imap\.gmail/);
    expect(window.draftsSaved).toBe(1);
    expect(transport).not.toHaveBeenCalled();
  });

  it("an account with no Drafts folder is a fixed 500 (mail_no_folder)", async () => {
    readInWindow(openWindow("content"), 7);
    setup = (f) => f.list.mockResolvedValue([MAILBOXES[0]]);
    const response = await save(VALID);
    expect(response.status).toBe(500);
    expect((await errorOf(response)).details?.reason).toBe("mail_no_folder");
  });

  it("an answer the gate does not know is a refusal, never an allow", async () => {
    const { parseDraftUse } = await import("@/lib/agent-api/mail-draft");
    expect(parseDraftUse({ ok: true })).toEqual({ ok: false, reason: "unexpected_answer" });
    expect(parseDraftUse(null)).toEqual({ ok: false, reason: "unexpected_answer" });
  });

  it("501 when the server has no draft wiring (fails closed)", async () => {
    delete state.deps!.mail!.draft;
    expect((await save(VALID)).status).toBe(501);
    delete state.deps!.mail;
    expect((await save(VALID)).status).toBe(501);
  });
});

describe("parseReferences", () => {
  it("reads folded ids and ignores everything else", () => {
    expect(
      draftLib.parseReferences(
        Buffer.from("References: <a@x>\r\n\t<b@y> junk <c d>\r\n <e@z>\r\n\r\n"),
      ),
    ).toEqual(["<a@x>", "<b@y>", "<e@z>"]);
    expect(draftLib.parseReferences(undefined)).toEqual([]);
  });
});
