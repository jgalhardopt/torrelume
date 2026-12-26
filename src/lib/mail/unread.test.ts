import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  cachedUnread,
  countUnread,
  forgetUnread,
  UNREAD_TTL_MS,
  type UnreadSummary,
} from "./unread";
import type { MailAccount, MailCredentials } from "./types";

const NOW = new Date("2026-12-12T10:00:00Z");

function account(id: string, label: string): MailCredentials {
  return { id, label, password: "pw" } as unknown as MailCredentials;
}

const summary = (total: number): UnreadSummary => ({
  total,
  accounts: [],
  failed: [],
  checkedAt: NOW.toISOString(),
});

beforeEach(() => {
  forgetUnread();
});

describe("countUnread", () => {
  it("adds every account's INBOX unseen count", async () => {
    const count = vi.fn(async (a: MailCredentials) => (a.id === "a" ? 3 : 4));
    const result = await countUnread(
      [account("a", "Gmail"), account("b", "Studio")],
      [],
      NOW,
      count,
    );
    expect(result).toEqual({
      total: 7,
      accounts: [
        { id: "a", label: "Gmail", unseen: 3 },
        { id: "b", label: "Studio", unseen: 4 },
      ],
      failed: [],
      checkedAt: NOW.toISOString(),
    });
  });

  it("leaves a failing account out of the total and lists it, with the ones without a password", async () => {
    const count = vi.fn(async (a: MailCredentials) => {
      if (a.id === "b") throw new Error("timeout");
      return 2;
    });
    const missing = [{ id: "c", label: "Sem palavra-passe" } as MailAccount];
    const result = await countUnread([account("a", "A"), account("b", "B")], missing, NOW, count);
    expect(result.total).toBe(2);
    expect(result.failed).toEqual([
      { id: "c", label: "Sem palavra-passe" },
      { id: "b", label: "B" },
    ]);
  });

  it("treats a nonsense count as a failure, not a figure", async () => {
    const count = vi.fn(async () => Number.NaN);
    const result = await countUnread([account("a", "A")], [], NOW, count);
    expect(result.total).toBe(0);
    expect(result.failed).toEqual([{ id: "a", label: "A" }]);
  });

  it("is zero with no accounts at all", async () => {
    expect((await countUnread([], [], NOW, vi.fn())).total).toBe(0);
  });
});

describe("cachedUnread", () => {
  it("serves one count for a minute, then counts again", async () => {
    const load = vi.fn().mockResolvedValueOnce(summary(1)).mockResolvedValueOnce(summary(2));
    expect((await cachedUnread(load, 0)).total).toBe(1);
    expect((await cachedUnread(load, UNREAD_TTL_MS - 1)).total).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
    expect((await cachedUnread(load, UNREAD_TTL_MS)).total).toBe(2);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("shares one count between callers that arrive while it runs", async () => {
    let release: (value: UnreadSummary) => void = () => {};
    const load = vi.fn(() => new Promise<UnreadSummary>((resolve) => (release = resolve)));
    const first = cachedUnread(load, 0);
    const second = cachedUnread(load, 0);
    release(summary(5));
    expect((await first).total).toBe(5);
    expect((await second).total).toBe(5);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("forgetUnread drops the answer, and a count begun before it is not kept", async () => {
    const load = vi.fn().mockResolvedValue(summary(1));
    await cachedUnread(load, 0);
    forgetUnread();
    await cachedUnread(load, 1);
    expect(load).toHaveBeenCalledTimes(2);

    let release: (value: UnreadSummary) => void = () => {};
    const slow = vi.fn(() => new Promise<UnreadSummary>((resolve) => (release = resolve)));
    forgetUnread();
    const pending = cachedUnread(slow, 2);
    forgetUnread(); // a message was read while the count ran
    release(summary(9));
    expect((await pending).total).toBe(9);
    const after = vi.fn().mockResolvedValue(summary(8));
    expect((await cachedUnread(after, 3)).total).toBe(8);
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("a failed count is not cached", async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error("db")).mockResolvedValueOnce(summary(4));
    await expect(cachedUnread(load, 0)).rejects.toThrow("db");
    expect((await cachedUnread(load, 1)).total).toBe(4);
  });
});
