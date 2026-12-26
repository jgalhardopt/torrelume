/**
 * Correio on an English install in another zone: the sentences built in code, and the moments in them.
 */
import { describe, expect, it } from "vitest";

import { formatBytes } from "@/components/mail/draft";
import { ruleSummary } from "@/components/mail/RulesPanel";
import { defaultWhen } from "@/components/mail/schedule";
import { asInstance } from "@/test/with-instance";

import { clock, closingLine, statusWords, type MailGrantView } from "./atlas-access";
import { failureText } from "./outbox";
import { forwardIntro, quoteForReply, replyIntro } from "./reply";
import { momentPhrase } from "./when";

asInstance({ locale: "en", timeZone: "Asia/Kolkata" });

const line = (over: Partial<Parameters<typeof closingLine>[0]>) =>
  closingLine({
    accountLabels: ["Gmail"],
    accounts: 1,
    openedAt: "2026-12-10T03:42:00Z",
    endedAt: "2026-12-10T04:12:00Z",
    endedHow: "expired",
    headersListed: 0,
    bodiesRead: 0,
    draftsSaved: 0,
    ...over,
  });

describe("English", () => {
  it("closing lines", () => {
    expect(line({ headersListed: 12, bodiesRead: 3 })).toBe(
      "✉️ Atlas read 12 headers and 3 messages (Gmail, 09:12–09:42).",
    );
    expect(line({ headersListed: 1, bodiesRead: 1, draftsSaved: 1, endedHow: "owner" })).toBe(
      "✉️ Atlas read 1 header and 1 message and saved 1 draft (Gmail, 09:12–09:42). Closed by you.",
    );
    expect(line({ draftsSaved: 2 })).toBe("✉️ Atlas saved 2 drafts (Gmail, 09:12–09:42).");
    expect(line({ endedHow: "key_suspended" })).toBe(
      "✉️ Atlas read nothing (Gmail, 09:12–09:42). Closed by Stop everything.",
    );
  });

  it("a window's state", () => {
    const grant = { status: "closed", closedReason: "expired" } as MailGrantView;
    const now = new Date("2026-12-10T10:00:00Z");
    expect(statusWords(grant, now)).toBe("closed");
    expect(statusWords({ ...grant, status: "refused" }, now)).toBe("refused");
    expect(statusWords({ ...grant, status: "open", expiresAt: null }, now)).toBe("ended");
    expect(clock("2026-12-10T10:00:00Z")).toBe("15:30");
  });

  it("the line above a quoted or forwarded message", () => {
    const parent = {
      from: [{ name: "Tomas", address: "tomas@x.example" }],
      to: [],
      cc: [],
      subject: "Hi",
      date: "2026-05-10T20:30:00Z",
      text: "one",
    };
    expect(replyIntro(parent)).toBe("On 11 May 2026, 02:00, Tomas <tomas@x.example> wrote:");
    expect(replyIntro({ from: [], date: null })).toBe("someone wrote:");
    expect(quoteForReply(parent)).toBe(
      "\n\nOn 11 May 2026, 02:00, Tomas <tomas@x.example> wrote:\n> one\n",
    );
    expect(forwardIntro(parent)).toContain("Date: 11 May 2026, 02:00");
  });

  it("scheduled messages", () => {
    expect(momentPhrase("2026-12-11T03:30:00Z")).toBe("11 Dec at 09:00");
    // 20:00 UTC is already the next day there.
    expect(defaultWhen(new Date("2026-12-10T20:00:00Z"))).toEqual({
      date: "2026-12-12",
      time: "09:00",
    });
    const row = {
      subject: "Hello",
      send_at: "2026-12-11T03:30:00Z",
      to_addrs: ["a@x.example"],
      cc_addrs: [],
      envelope_to: ["a@x.example"],
    };
    expect(failureText(row, "Because.")).toContain('"Hello" to a@x.example (11 Dec at 09:00)');
  });

  it("rules and sizes", () => {
    const rule = {
      match: "any",
      from_contains: "invoices@",
      to_contains: null,
      subject_contains: "invoice",
      has_attachment: null,
      tag_id: "t",
      mark_read: true,
      move_to: null,
      link_project_id: null,
    } as never as Parameters<typeof ruleSummary>[0];
    expect(ruleSummary(rule, [{ id: "t", name: "Invoices" } as never])).toBe(
      'From contains "invoices@" or Subject contains "invoice" → tag Invoices, mark as read',
    );
    expect(formatBytes(1.5 * 1024 * 1024)).toBe("1.5 MB");
  });
});
