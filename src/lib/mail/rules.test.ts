// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const scanInbox = vi.fn();
const applyInboxActions = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("./imap", () => ({ scanInbox, applyInboxActions }));
vi.mock("./accounts", () => ({ loadAllMailCredentials: vi.fn() }));
const writeEmailLink = vi.fn();
const matchContacts = vi.fn();
const ownAddresses = vi.fn();
vi.mock("@/lib/crm/email-link", () => ({ writeEmailLink, matchContacts, ownAddresses }));

const { decide, handleMailRulesCron, ruleMatches, runMailRules } = await import("./rules");
type Rule = Parameters<typeof decide>[0][number];

const ACC = "11111111-1111-4111-8111-111111111111";
const OTHER = "99999999-9999-4999-8999-999999999999";
const TAG = "22222222-2222-4222-8222-222222222222";
const PROJ = "33333333-3333-4333-8333-333333333333";
const PROJ2 = "44444444-4444-4444-8444-444444444444";

const rule = (over: Partial<Rule> = {}): Rule => ({
  id: "r1",
  name: "r",
  enabled: true,
  account_id: null,
  match: "all",
  from_contains: null,
  to_contains: null,
  subject_contains: null,
  has_attachment: null,
  tag_id: null,
  mark_read: false,
  move_to: null,
  link_project_id: null,
  sort_order: 0,
  created_at: "",
  updated_at: "",
  ...over,
});

const msg = (over: Record<string, unknown> = {}) =>
  ({
    accountId: ACC,
    mailbox: "INBOX",
    uid: 10,
    messageId: "<m@x.example>",
    from: [{ name: "Faturação Fennimoor", address: "Faturas@Fennimoor.example" }],
    to: [{ name: "", address: "alex@example.com" }],
    subject: "Fatura 12/2026",
    date: "2026-12-10T10:00:00.000Z",
    receivedAt: null,
    seen: false,
    flagged: false,
    hasAttachments: true,
    ...over,
  }) as never;

describe("ruleMatches", () => {
  it("contains, case-insensitive, on the name and the address", () => {
    expect(ruleMatches(rule({ from_contains: "faturas@" }), msg())).toBe(true);
    expect(ruleMatches(rule({ from_contains: "faturação" }), msg())).toBe(true);
    expect(ruleMatches(rule({ to_contains: "@example.com" }), msg())).toBe(true);
    expect(ruleMatches(rule({ subject_contains: "FATURA" }), msg())).toBe(true);
    expect(ruleMatches(rule({ subject_contains: "recibo" }), msg())).toBe(false);
  });

  it("an address or domain is compared with addresses only: a display name can claim any", () => {
    const spoof = msg({
      from: [{ name: "faturas@fennimoor.example", address: "someone@elsewhere.example" }],
      to: [{ name: "alex@example.com", address: "list@elsewhere.example" }],
    });
    expect(ruleMatches(rule({ from_contains: "faturas@fennimoor.example" }), spoof)).toBe(false);
    expect(ruleMatches(rule({ from_contains: "fennimoor.example" }), spoof)).toBe(false);
    expect(ruleMatches(rule({ to_contains: "@example.com" }), spoof)).toBe(false);
    expect(ruleMatches(rule({ from_contains: "@elsewhere.example" }), spoof)).toBe(true);
  });

  it("a name with a dot still matches display names", () => {
    const doctor = msg({ from: [{ name: "Dr. Silva", address: "clinic@elsewhere.example" }] });
    expect(ruleMatches(rule({ from_contains: "Dr. Silva" }), doctor)).toBe(true);
    expect(ruleMatches(rule({ from_contains: "dr." }), doctor)).toBe(true);
    const spoof = msg({ from: [{ name: "pay.harbor.example", address: "x@elsewhere.example" }] });
    for (const condition of [".harbor.example", "pay.harbor.example", " harbor.example "]) {
      expect(ruleMatches(rule({ from_contains: condition }), spoof), condition).toBe(false);
    }
  });

  it("no display name satisfies a rule for a domain or an address, in whatever form", () => {
    const from = (name: string) => msg({ from: [{ name, address: "someone@elsewhere.example" }] });
    for (const [condition, name] of [
      ["bank.example", "bank.example support"],
      ["bank.", "bank.example support"],
      [".bank.example", "pay.bank.example support"],
      ["@bank.example", "support @bank.example"],
      ["pay @ bank", "pay @ bank"],
      ["Bank <pay@bank.example>", "Bank <pay@bank.example>"],
    ] as const) {
      expect(ruleMatches(rule({ from_contains: condition }), from(name)), condition).toBe(false);
    }
    // With a space and no "@" it is a name.
    expect(ruleMatches(rule({ from_contains: "Silva & Co. Lda" }), from("Silva & Co. Lda"))).toBe(
      true,
    );
  });

  it("all vs any, and the attachment condition", () => {
    const both = { from_contains: "fennimoor", subject_contains: "recibo" };
    expect(ruleMatches(rule(both), msg())).toBe(false);
    expect(ruleMatches(rule({ ...both, match: "any" }), msg())).toBe(true);
    expect(ruleMatches(rule({ has_attachment: true }), msg())).toBe(true);
    expect(ruleMatches(rule({ has_attachment: false }), msg())).toBe(false);
    expect(ruleMatches(rule(), msg())).toBe(false);
  });
});

describe("decide", () => {
  it("collects tags and read marks in order; the first move ends the rules", () => {
    const rules = [
      rule({ id: "a", from_contains: "fennimoor", tag_id: TAG }),
      rule({
        id: "b",
        subject_contains: "fatura",
        mark_read: true,
        move_to: "Faturas",
        account_id: ACC,
      }),
      rule({
        id: "c",
        subject_contains: "fatura",
        tag_id: "later",
        move_to: "Outra",
        account_id: ACC,
      }),
    ];
    expect(decide(rules, ACC, msg())).toEqual({
      tags: [TAG],
      linkProjects: [],
      markRead: true,
      moveTo: "Faturas",
    });
  });

  it("skips disabled rules and other accounts' rules", () => {
    const rules = [
      rule({ subject_contains: "fatura", tag_id: TAG, enabled: false }),
      rule({ subject_contains: "fatura", mark_read: true, account_id: OTHER }),
    ];
    expect(decide(rules, ACC, msg())).toEqual({
      tags: [],
      linkProjects: [],
      markRead: false,
      moveTo: null,
    });
  });

  it("collects project links (once each), the move's own included", () => {
    const rules = [
      rule({ id: "a", from_contains: "fennimoor", link_project_id: PROJ }),
      rule({ id: "b", subject_contains: "fatura", link_project_id: PROJ }),
      rule({ id: "c", subject_contains: "fatura", link_project_id: PROJ2, move_to: "F" }),
      rule({ id: "d", subject_contains: "fatura", link_project_id: "never" }),
    ];
    expect(decide(rules, ACC, msg())).toMatchObject({ linkProjects: [PROJ, PROJ2], moveTo: "F" });
  });
});

function db(rules: Rule[], cursors: unknown[] = [], interactions: unknown[] = []) {
  const calls: { table: string; op: string; value?: unknown }[] = [];
  const from = (table: string) => {
    const b: Record<string, unknown> = {};
    const result =
      table === "mail_rules"
        ? { data: rules, error: null }
        : table === "mail_rule_cursors"
          ? { data: cursors, error: null }
          : table === "interactions"
            ? { data: interactions, error: null }
            : { data: null, error: null };
    for (const k of ["select", "eq", "order", "in"]) b[k] = () => b;
    b.upsert = (value: unknown) => {
      calls.push({ table, op: "upsert", value });
      return Promise.resolve({ data: null, error: null });
    };
    b.then = (resolve: (v: unknown) => unknown) => Promise.resolve(result).then(resolve);
    return b;
  };
  return { client: { from } as never, calls };
}

const ACCOUNT = { id: ACC, label: "G" } as never;

beforeEach(() => {
  vi.clearAllMocks();
  applyInboxActions.mockResolvedValue({ read: 0, moved: 0, failed: 0 });
});

describe("runMailRules", () => {
  it("does nothing, and opens no mailbox, when there is no rule", async () => {
    const { client } = db([]);
    expect(await runMailRules({ db: client, accounts: async () => [ACCOUNT] })).toMatchObject({
      accounts: 0,
      messages: 0,
    });
    expect(scanInbox).not.toHaveBeenCalled();
  });

  it("tags in torrelume, reads/moves on the server, then moves the cursor", async () => {
    scanInbox.mockResolvedValue({
      uidValidity: 7,
      lastUid: 10,
      messages: [msg()],
      restarted: false,
    });
    applyInboxActions.mockResolvedValue({ read: 1, moved: 1, failed: 0 });
    const { client, calls } = db(
      [
        rule({
          from_contains: "fennimoor",
          tag_id: TAG,
          mark_read: true,
          move_to: "Faturas",
          account_id: ACC,
        }),
      ],
      [{ account_id: ACC, uidvalidity: 7, last_uid: 9 }],
    );
    const counts = await runMailRules({ db: client, accounts: async () => [ACCOUNT] });
    expect(counts).toEqual({
      accounts: 1,
      messages: 1,
      tagged: 1,
      linked: 0,
      read: 1,
      moved: 1,
      failed: 0,
    });
    expect(scanInbox).toHaveBeenCalledWith(ACCOUNT, { uidValidity: 7, lastUid: 9 });
    expect(calls[0]).toMatchObject({
      table: "mail_message_tags",
      value: [
        expect.objectContaining({
          account_id: ACC,
          message_id: "<m@x.example>",
          tag_id: TAG,
          mailbox: "Faturas",
          subject: "Fatura 12/2026",
        }),
      ],
    });
    expect(applyInboxActions).toHaveBeenCalledWith(ACCOUNT, [
      { uid: 10, markRead: true, moveTo: "Faturas" },
    ]);
    expect(calls.at(-1)).toMatchObject({
      table: "mail_rule_cursors",
      value: { account_id: ACC, uidvalidity: 7, last_uid: 10 },
    });
  });

  it("one hostile message does not cost the others their tags", async () => {
    const long = "😀".repeat(400);
    scanInbox.mockResolvedValue({
      uidValidity: 7,
      lastUid: 14,
      messages: [
        msg({
          uid: 11,
          messageId: "<ok-1@x.example>",
          from: [{ name: long, address: "a@fennimoor.example" }],
        }),
        msg({ uid: 12, messageId: "<ok-1@x.example>" }), // the same message twice
        msg({ uid: 13, messageId: "<two words@x.example>" }),
        msg({ uid: 14, messageId: "<refused@x.example>" }),
      ],
      restarted: false,
    });
    const { client, calls } = db([rule({ from_contains: "fennimoor", tag_id: TAG })]);
    const from = client as unknown as { from: (t: string) => Record<string, unknown> };
    const original = from.from;
    from.from = (table: string) => {
      const b = original(table);
      if (table !== "mail_message_tags") return b;
      const upsert = b.upsert as (v: { message_id: string }[]) => Promise<unknown>;
      b.upsert = async (rows: { message_id: string }[]) => {
        await upsert(rows);
        const bad = rows.some((r) => r.message_id === "<refused@x.example>");
        return { data: null, error: bad ? { message: "check violation" } : null };
      };
      return b;
    };
    const counts = await runMailRules({ db: client, accounts: async () => [ACCOUNT] });
    expect(counts).toMatchObject({ messages: 4, tagged: 1, failed: 2 });
    const batch = calls[0]!.value as { message_id: string; from_name: string | null }[];
    expect(batch.map((r) => r.message_id)).toEqual(["<ok-1@x.example>", "<refused@x.example>"]);
    expect(batch.every((r) => [...(r.from_name ?? "")].length <= 200)).toBe(true);
  });

  it("links the email to the rule's project: headers only, people matched", async () => {
    scanInbox.mockResolvedValue({
      uidValidity: 7,
      lastUid: 10,
      messages: [msg()],
      restarted: false,
    });
    ownAddresses.mockResolvedValue(new Set(["alex@example.com"]));
    matchContacts.mockResolvedValue([{ id: "c1", name: "Tomas", organization_id: null }]);
    writeEmailLink.mockResolvedValue({ ok: true, id: "i1", created: true });
    const { client } = db(
      [rule({ from_contains: "fennimoor", link_project_id: PROJ })],
      [{ account_id: ACC, uidvalidity: 7, last_uid: 9 }],
    );
    const counts = await runMailRules({ db: client, accounts: async () => [ACCOUNT] });
    expect(counts).toMatchObject({ messages: 1, linked: 1, tagged: 0, failed: 0 });
    expect(matchContacts).toHaveBeenCalledWith(client, ["faturas@fennimoor.example"]);
    expect(writeEmailLink).toHaveBeenCalledWith(client, {
      projectId: PROJ,
      accountId: ACC,
      messageId: "<m@x.example>",
      mailbox: "INBOX",
      uid: 10,
      from: "faturas@fennimoor.example",
      subject: "Fatura 12/2026",
      date: "2026-12-10T10:00:00.000Z",
      direction: "in",
      contactIds: ["c1"],
      createdBy: "mail-rules",
    });
    expect(applyInboxActions).toHaveBeenCalledWith(ACCOUNT, []);
  });

  it("skips a message already linked to that project", async () => {
    scanInbox.mockResolvedValue({
      uidValidity: 7,
      lastUid: 10,
      messages: [msg()],
      restarted: false,
    });
    const { client } = db(
      [rule({ from_contains: "fennimoor", link_project_id: PROJ })],
      [],
      [{ project_id: PROJ, mail_message_id: "<m@x.example>" }],
    );
    const counts = await runMailRules({ db: client, accounts: async () => [ACCOUNT] });
    expect(counts).toMatchObject({ linked: 0, failed: 0 });
    expect(writeEmailLink).not.toHaveBeenCalled();
  });

  it("a failed lookup of existing links only costs the shortcut", async () => {
    scanInbox.mockResolvedValue({
      uidValidity: 7,
      lastUid: 10,
      messages: [msg()],
      restarted: false,
    });
    ownAddresses.mockResolvedValue(new Set());
    matchContacts.mockResolvedValue([]);
    writeEmailLink.mockResolvedValue({ ok: true, id: "i1", created: false });
    const { client } = db([rule({ from_contains: "fennimoor", link_project_id: PROJ })]);
    const from = client as unknown as { from: (t: string) => Record<string, unknown> };
    const original = from.from;
    from.from = (table: string) => {
      const b = original(table);
      if (table === "interactions") {
        b.then = (resolve: (v: unknown) => unknown) =>
          Promise.resolve({ data: null, error: { message: "uri too long" } }).then(resolve);
      }
      return b;
    };
    const counts = await runMailRules({ db: client, accounts: async () => [ACCOUNT] });
    expect(writeEmailLink).toHaveBeenCalledTimes(1);
    expect(counts).toMatchObject({ linked: 0, failed: 0 });
  });

  it("a second run while one is going answers busy", async () => {
    const lock = { running: true };
    expect(await runMailRules({ db: db([rule()]).client, lock })).toMatchObject({
      busy: true,
      messages: 0,
    });
  });
});

describe("handleMailRulesCron", () => {
  it("refuses a wrong secret and never runs", async () => {
    const out = await handleMailRulesCron(
      { cronSecret: "s3cret", db: db([rule({ subject_contains: "x", mark_read: true })]).client },
      new Request("http://x/api/cron/mail-rules", {
        method: "POST",
        headers: { "X-Cron-Secret": "nope" },
      }),
    );
    expect(out.status).toBe(401);
    expect(scanInbox).not.toHaveBeenCalled();
  });
});
