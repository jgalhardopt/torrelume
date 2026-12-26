/**
 * @vitest-environment node
 *
 * ADR-0026 D3 — the digest, pure part: which slot is due (Lisbon wall clock), which
 * window of mail it covers, and that a digest item is the whitelist (account, sender, subject,
 * date) whatever a summary carries.
 */
import { describe, expect, it } from "vitest";

import {
  buildDigest,
  digestWindowFrom,
  dueSlot,
  inWindow,
  mailDigestSchema,
  previousSlot,
  topSenders,
} from "./digest";
import {
  DEFAULT_MAIL_DIGEST_SETTINGS,
  parseStoredDigestSettings,
  type MailDigestSettings,
} from "./digest-settings";
import type { MessageSummary } from "./types";
import { asInstance } from "@/test/with-instance";

const ACC = "11111111-1111-4111-8111-111111111111";
const ON: MailDigestSettings = {
  ...DEFAULT_MAIL_DIGEST_SETTINGS,
  enabled: true,
  account_ids: [ACC],
};

function summary(over: Partial<MessageSummary> = {}): MessageSummary {
  return {
    accountId: ACC,
    mailbox: "INBOX",
    uid: 1,
    messageId: "<m@x>",
    from: [{ name: "Contabilista", address: "conta@example.com" }],
    to: [{ name: "Alex", address: "alex@example.com" }],
    subject: "Fatura de novembro",
    date: "2026-12-10T07:00:00.000Z",
    receivedAt: "2026-12-10T07:00:01.000Z",
    seen: false,
    flagged: true,
    hasAttachments: true,
    size: 1234,
    ...over,
  };
}

describe("dueSlot (Europe/Lisbon)", () => {
  it("is the time of today when it passed less than 30 minutes ago, on a chosen weekday", () => {
    // Thursday 10 Dec 2026, Lisbon = UTC in winter.
    expect(dueSlot(ON, new Date("2026-12-10T08:20:00Z"))?.toISOString()).toBe(
      "2026-12-10T08:15:00.000Z",
    );
    expect(dueSlot(ON, new Date("2026-12-10T08:15:00Z"))?.toISOString()).toBe(
      "2026-12-10T08:15:00.000Z",
    );
  });

  it("nothing before the time, after the grace, on a day not chosen, or when off", () => {
    expect(dueSlot(ON, new Date("2026-12-10T08:14:59Z"))).toBeNull();
    expect(dueSlot(ON, new Date("2026-12-10T08:45:00Z"))).toBeNull();
    expect(dueSlot(ON, new Date("2026-12-12T08:20:00Z"))).toBeNull(); // Saturday
    expect(dueSlot({ ...ON, enabled: false }, new Date("2026-12-10T08:20:00Z"))).toBeNull();
    expect(dueSlot({ ...ON, account_ids: [] }, new Date("2026-12-10T08:20:00Z"))).toBeNull();
  });

  it("follows Lisbon summer time and a slot just before midnight", () => {
    // 1 July 2026 (Wednesday), Lisbon = UTC+1: 08:15 there is 07:15Z.
    expect(dueSlot(ON, new Date("2026-07-01T07:20:00Z"))?.toISOString()).toBe(
      "2026-07-01T07:15:00.000Z",
    );
    const late = { ...ON, times: ["23:50"], weekdays: [1, 2, 3, 4, 5, 6, 7] };
    expect(dueSlot(late, new Date("2026-12-11T00:05:00Z"))?.toISOString()).toBe(
      "2026-12-10T23:50:00.000Z",
    );
  });

  it("picks the latest of two due times", () => {
    const two = { ...ON, times: ["08:00", "08:15"] };
    expect(dueSlot(two, new Date("2026-12-10T08:20:00Z"))?.toISOString()).toBe(
      "2026-12-10T08:15:00.000Z",
    );
  });
});

describe("the window", () => {
  it("starts at the previous slot of the schedule (Monday looks back to Friday)", () => {
    const monday = new Date("2026-12-14T08:15:00Z");
    expect(previousSlot(ON, monday)?.toISOString()).toBe("2026-12-11T08:15:00.000Z");
    expect(digestWindowFrom(ON, monday).toISOString()).toBe("2026-12-11T08:15:00.000Z");
    const twice = { ...ON, times: ["08:15", "18:00"] };
    expect(previousSlot(twice, new Date("2026-12-10T08:15:00Z"))?.toISOString()).toBe(
      "2026-12-09T18:00:00.000Z",
    );
  });

  it("never looks back more than 7 days (a weekly slot)", () => {
    const weekly = { ...ON, weekdays: [4] };
    const slot = new Date("2026-12-10T08:15:00Z");
    // The previous Thursday is exactly 7 days back.
    expect(digestWindowFrom(weekly, slot).toISOString()).toBe("2026-12-03T08:15:00.000Z");
  });

  it("starts at the last digest that worked, still at most 7 days back", () => {
    const slot = new Date("2026-12-10T08:15:00Z");
    const from = (last: string) => digestWindowFrom(ON, slot, new Date(last)).toISOString();
    expect(from("2026-12-07T08:15:00Z")).toBe("2026-12-07T08:15:00.000Z");
    expect(from("2026-11-01T08:15:00Z")).toBe("2026-12-03T08:15:00.000Z");
    // A slot from the future (the clock went back) says nothing.
    expect(from("2026-12-11T08:15:00Z")).toBe("2026-12-09T08:15:00.000Z");
  });

  it("keeps what arrived since the start; a message with no date is kept", () => {
    const from = new Date("2026-12-10T06:00:00Z");
    const kept = inWindow(
      [
        summary({ uid: 1, receivedAt: "2026-12-10T05:59:59Z" }),
        summary({ uid: 2, receivedAt: "2026-12-10T06:00:00Z" }),
        summary({ uid: 3, receivedAt: null, date: "2026-12-10T07:00:00Z" }),
        summary({ uid: 4, receivedAt: null, date: null }),
      ],
      from,
    );
    expect(kept.map((m) => m.uid)).toEqual([2, 3, 4]);
  });
});

describe("buildDigest", () => {
  const base = {
    slotAt: new Date("2026-12-10T08:15:00Z"),
    windowFrom: new Date("2026-12-09T08:15:00Z"),
    now: new Date("2026-12-10T08:16:00Z"),
  };

  it("counts per account, top senders and the newest messages, whitelisted", () => {
    const digest = buildDigest({
      ...base,
      accounts: [
        {
          accountId: ACC,
          label: "Gmail",
          failed: false,
          folders: [
            {
              folder: "INBOX",
              matched: 3,
              messages: [
                summary({ uid: 3, receivedAt: "2026-12-10T08:00:00Z", seen: true }),
                summary({
                  uid: 2,
                  receivedAt: "2026-12-10T07:00:00Z",
                  from: [{ name: "", address: "banco@example.com" }],
                  subject: "Extrato\u0000\nmensal",
                }),
                summary({ uid: 1, receivedAt: "2026-12-08T07:00:00Z" }), // before the window
              ],
            },
          ],
        },
      ],
    });
    expect(mailDigestSchema.safeParse(digest).success).toBe(true);
    expect(digest.total).toBe(2);
    expect(digest.unseen).toBe(1);
    expect(digest.accounts).toEqual([
      { account_id: ACC, label: "Gmail", count: 2, unseen: 1, more: false, failed: false },
    ]);
    expect(digest.account_senders).toEqual([
      { account_id: ACC, key: "banco@example.com", sender: "banco@example.com", count: 1 },
      { account_id: ACC, key: "conta@example.com", sender: "Contabilista", count: 1 },
    ]);
    expect(topSenders(digest.account_senders)).toEqual([
      { sender: "banco@example.com", count: 1 },
      { sender: "Contabilista", count: 1 },
    ]);
    expect(digest.messages).toEqual([
      {
        account_id: ACC,
        account_label: "Gmail",
        from_name: "Contabilista",
        from_address: "conta@example.com",
        subject: "Fatura de novembro",
        date: "2026-12-10T08:00:00Z",
      },
      {
        account_id: ACC,
        account_label: "Gmail",
        from_name: "",
        from_address: "banco@example.com",
        subject: "Extrato mensal",
        date: "2026-12-10T07:00:00Z",
      },
    ]);
  });

  it("never carries a body, a snippet, recipients, flags or UIDs, whatever the summary holds", () => {
    const digest = buildDigest({
      ...base,
      accounts: [
        {
          accountId: ACC,
          label: "Gmail",
          failed: false,
          folders: [
            {
              folder: "INBOX",
              matched: 1,
              messages: [
                {
                  ...summary({ snippet: "SEGREDO do corpo da mensagem" }),
                  // A reader that handed in more than a summary: none of it may pass.
                  ...({ text: "SEGREDO texto", html: "<p>SEGREDO</p>" } as object),
                } as MessageSummary,
              ],
            },
          ],
        },
      ],
    });
    const json = JSON.stringify(digest);
    expect(json).not.toContain("SEGREDO");
    expect(json).not.toContain("alex@example.com");
    expect(Object.keys(digest.messages[0]!).sort()).toEqual(
      ["account_id", "account_label", "date", "from_address", "from_name", "subject"].sort(),
    );
    expect(json).not.toMatch(/"(body|text|text_fenced|html|snippet|excerpt|content|source)"\s*:/);
  });

  it("says `more` when a folder's newest 50 are all in the window and more matched", () => {
    const fifty = Array.from({ length: 50 }, (_, i) =>
      summary({ uid: 100 - i, receivedAt: "2026-12-10T07:00:00Z" }),
    );
    const digest = buildDigest({
      ...base,
      accounts: [
        {
          accountId: ACC,
          label: "Gmail",
          failed: false,
          folders: [{ folder: "INBOX", matched: 80, messages: fifty }],
        },
      ],
    });
    expect(digest.accounts[0]).toMatchObject({ count: 50, more: true });
    expect(digest.messages).toHaveLength(15);
    expect(topSenders(digest.account_senders)).toEqual([{ sender: "Contabilista", count: 50 }]);
  });

  it("an account that failed is listed with no count", () => {
    const digest = buildDigest({
      ...base,
      accounts: [{ accountId: ACC, label: "", folders: [], failed: true }],
    });
    expect(digest.accounts).toEqual([
      { account_id: ACC, label: "", count: 0, unseen: 0, more: false, failed: true },
    ]);
  });
});

describe("topSenders", () => {
  it("merges one sender across accounts and keeps the top 5", () => {
    const entries = [
      { account_id: "a", key: "x@e", sender: "X", count: 2 },
      { account_id: "b", key: "x@e", sender: "X", count: 3 },
      ...["p", "q", "r", "s", "t"].map((k, i) => ({
        account_id: "a",
        key: `${k}@e`,
        sender: k.toUpperCase(),
        count: 4 - Math.min(i, 3),
      })),
    ];
    const top = topSenders(entries);
    expect(top).toHaveLength(5);
    expect(top[0]).toEqual({ sender: "X", count: 5 });
  });
});

describe("the stored setting", () => {
  it("drops unknown keys (a tampered `scope`) and normalises lists", () => {
    const parsed = parseStoredDigestSettings({
      enabled: true,
      account_ids: [ACC, ACC],
      folders: ["INBOX"],
      times: ["18:00", "08:15", "08:15"],
      weekdays: [5, 1],
      scope: "content",
      include_body: true,
    });
    expect(parsed).toEqual({
      enabled: true,
      account_ids: [ACC],
      folders: ["INBOX"],
      times: ["08:15", "18:00"],
      weekdays: [1, 5],
    });
  });

  it("an unreadable row is the default: switched off", () => {
    expect(parseStoredDigestSettings(null)).toEqual(DEFAULT_MAIL_DIGEST_SETTINGS);
    expect(parseStoredDigestSettings({ enabled: true, times: ["25:00"] })).toEqual(
      DEFAULT_MAIL_DIGEST_SETTINGS,
    );
    expect(parseStoredDigestSettings({ ...ON, account_ids: [] })).toEqual(
      DEFAULT_MAIL_DIGEST_SETTINGS,
    );
  });
});

describe.each([
  // 08:15 on Thursday 9 July and on Friday 11 December 2026.
  {
    zone: "America/New_York",
    july: "2026-07-09T12:15:00.000Z",
    december: "2026-12-11T13:15:00.000Z",
  },
  { zone: "Asia/Kolkata", july: "2026-07-09T02:45:00.000Z", december: "2026-12-11T02:45:00.000Z" },
  {
    zone: "Pacific/Auckland",
    july: "2026-07-08T20:15:00.000Z",
    december: "2026-12-10T19:15:00.000Z",
  },
])("the schedule in $zone", ({ zone, july, december }) => {
  asInstance({ timeZone: zone });
  const late = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000);

  it("fires at 08:15 on its own clock, summer and winter", () => {
    for (const slot of [july, december]) {
      expect(dueSlot(ON, late(slot, 10))?.toISOString()).toBe(slot);
      expect(dueSlot(ON, late(slot, -1))).toBeNull();
      expect(dueSlot(ON, late(slot, 31))).toBeNull();
    }
  });

  it("counts weekdays on its own calendar", () => {
    const friday = { ...ON, weekdays: [5] };
    expect(dueSlot(friday, late(december, 5))?.toISOString()).toBe(december);
    expect(dueSlot(friday, late(july, 5))).toBeNull();
  });
});

describe("a digest time the clocks skip", () => {
  asInstance({ timeZone: "America/New_York" });
  it("runs once, after the gap", () => {
    const sunday = { ...ON, times: ["02:30"], weekdays: [7] };
    expect(dueSlot(sunday, new Date("2026-03-08T07:35:00Z"))?.toISOString()).toBe(
      "2026-03-08T07:30:00.000Z",
    );
  });
});
