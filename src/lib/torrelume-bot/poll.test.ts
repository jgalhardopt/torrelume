/**
 * @vitest-environment node
 *
 * ADR-0026 D10, A6 — the poll: one getUpdates long poll from the stored offset (none
 * when it is older than a day), each update handled in order and the offset moved past it only then
 * (never past an update the database could not take; following Telegram even downwards, as it
 * re-randomises update ids after a week idle), the sweep of finished requests, and the route's
 * secret, "not configured" answer and one-poll-at-a-time lock.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { TelegramUpdate } from "./api";
import { ACCOUNT, botDb, grantRow, telegramStub } from "./__fixtures__/bot-db";
import type { BotRuntime } from "./mail";
import { handleTorrelumeBotPoll, pollOnce, readOffset, storeOffset } from "./poll";

const OWNER = 4242;
const NONCE = "N".repeat(43);
const CONFIG = { token: "123:bot", adminChatId: String(OWNER), siteUrl: null };
const NOW = new Date("2026-12-10T10:12:00Z");

const tapUpdate = (update_id: number, from = OWNER): TelegramUpdate => ({
  update_id,
  callback_query: {
    id: `cbq-${update_id}`,
    from: { id: from },
    data: `m1:${NONCE}`,
    message: { message_id: 777, chat: { id: OWNER } },
  },
});

function setup(
  updates: TelegramUpdate[] | null,
  opts: {
    offset?: number;
    offsetUpdatedAt?: string;
    decide?: () => { data: unknown; error: unknown };
  } = {},
) {
  const db = botDb({
    offset: opts.offset ?? 0,
    ...(opts.offsetUpdatedAt === undefined ? {} : { offsetUpdatedAt: opts.offsetUpdatedAt }),
    grants: [grantRow()],
    accounts: [ACCOUNT],
    rpc: (fn) => {
      expect(fn).toBe("mail_grant_bot_decide");
      return opts.decide
        ? opts.decide()
        : { data: { ok: false, reason: "scope_mismatch", grant_id: null }, error: null };
    },
  });
  const tg = telegramStub((method) =>
    method === "getUpdates"
      ? updates === null
        ? { ok: false, description: "Unauthorized" }
        : { ok: true, result: updates }
      : { ok: true, result: true },
  );
  const rt: BotRuntime = { db: db.db, config: CONFIG, fetch: tg.fetch, now: () => NOW };
  return { db, tg, rt };
}

const offsetOf = (db: ReturnType<typeof botDb>) => db.tables.torrelume_bot_state[0]!.update_offset;

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("offset", () => {
  it("getUpdates starts at the stored offset, asks for taps and messages, long-polls", async () => {
    const { rt, tg } = setup([], { offset: 500 });
    await pollOnce(rt);
    expect(tg.calls[0]).toEqual({
      method: "getUpdates",
      body: { offset: 500, timeout: 25, limit: 20, allowed_updates: ["callback_query", "message"] },
    });
  });

  it("moves past each update once it is handled: last update_id + 1", async () => {
    const { rt, db } = setup([tapUpdate(502), tapUpdate(501)], { offset: 501 });
    const counts = await pollOnce(rt);
    expect(offsetOf(db)).toBe(503);
    expect(counts).toMatchObject({ updates: 2, handled: 2, taps: 2, stalled: false });
    // In order, each write forward-only.
    expect(
      db.writes
        .filter((w) => w.table === "torrelume_bot_state")
        .map((w) => [w.values.update_offset, w.filters]),
    ).toEqual([
      [502, ["id=1"]],
      [503, ["id=1"]],
    ]);
  });

  it("an empty poll writes nothing", async () => {
    const { rt, db } = setup([], { offset: 7 });
    expect(await pollOnce(rt)).toMatchObject({ updates: 0, handled: 0 });
    expect(db.writes.filter((w) => w.table === "torrelume_bot_state")).toHaveLength(0);
    expect(offsetOf(db)).toBe(7);
  });

  it("refused taps (not Alex, not a torrelume button) are handled: the offset moves past them", async () => {
    const { rt, db } = setup([
      tapUpdate(10, 999),
      { update_id: 11, message: { message_id: 1, chat: { id: 5 }, text: "hi" } },
    ]);
    const counts = await pollOnce(rt);
    expect(counts).toMatchObject({ handled: 2, taps: 1, forbidden: 1 });
    expect(offsetOf(db)).toBe(12);
  });

  it("the database failing on a tap: stops there, the offset stays before it", async () => {
    let calls = 0;
    const { rt, db } = setup([tapUpdate(20), tapUpdate(21), tapUpdate(22)], {
      offset: 20,
      decide: () =>
        ++calls === 2
          ? { data: null, error: { message: "down" } }
          : { data: { ok: false, reason: "nonce_used", grant_id: null }, error: null },
    });
    const counts = await pollOnce(rt);
    expect(counts).toMatchObject({ updates: 3, handled: 1, stalled: true });
    expect(offsetOf(db)).toBe(21); // 21 comes back next time; 22 was never touched
    expect(calls).toBe(2);
  });

  it("an update below the stored offset (Telegram re-randomised its ids) is handled; the offset follows", async () => {
    const { rt, db } = setup([tapUpdate(5), tapUpdate(6)], { offset: 900 });
    const counts = await pollOnce(rt);
    expect(counts).toMatchObject({ updates: 2, handled: 2 });
    expect(db.rpc).toHaveBeenCalledTimes(2);
    expect(offsetOf(db)).toBe(7);
  });

  it("an offset older than a day is not sent: Telegram answers from its earliest unconfirmed", async () => {
    const { rt, tg } = setup([], { offset: 900, offsetUpdatedAt: "2026-12-09T10:00:00Z" });
    expect(await readOffset(rt)).toBe(0);
    await pollOnce(rt);
    expect(tg.calls[0]!.body.offset).toBe(0);
    const fresh = setup([], { offset: 900, offsetUpdatedAt: "2026-12-09T10:13:00Z" });
    expect(await readOffset(fresh.rt)).toBe(900);
  });

  it("storeOffset stamps the time with the offset", async () => {
    const { rt, db } = setup([], { offset: 100 });
    await storeOffset(rt, 101);
    expect(db.tables.torrelume_bot_state[0]).toMatchObject({
      update_offset: 101,
      updated_at: NOW.toISOString(),
    });
  });

  it("Telegram failing: nothing handled, the offset untouched", async () => {
    const { rt, db } = setup(null, { offset: 3 });
    expect(await pollOnce(rt)).toMatchObject({ telegramFailed: true, handled: 0 });
    expect(offsetOf(db)).toBe(3);
  });

  it("the offset write failing stalls the run", async () => {
    const { rt } = setup([tapUpdate(1)]);
    const failing = botDb({
      grants: [grantRow()],
      failing: [{ table: "torrelume_bot_state", op: "update" }],
      rpc: () => ({ data: { ok: false, reason: "nonce_used", grant_id: null }, error: null }),
    });
    const counts = await pollOnce({ ...rt, db: failing.db });
    expect(counts).toMatchObject({ handled: 0, stalled: true });
  });

  it("each poll also sweeps messages whose request ended", async () => {
    const { rt, db, tg } = setup([]);
    db.tables.mail_grants[0]!.pending_until = "2026-12-10T10:00:00Z"; // lapsed
    db.tables.torrelume_bot_messages.push({
      grant_id: grantRow().id,
      chat_id: OWNER,
      message_id: 777,
      settled_at: null,
    });
    expect(await pollOnce(rt)).toMatchObject({ settled: 1 });
    expect(tg.calls.map((c) => c.method)).toEqual(["getUpdates", "editMessageText"]);
  });
});

describe("POST /api/internal/torrelume-bot/poll", () => {
  const req = (secret?: string) =>
    new Request("http://127.0.0.1:3000/api/internal/torrelume-bot/poll", {
      method: "POST",
      headers: secret === undefined ? {} : { "X-Cron-Secret": secret },
    });

  it("401 without the cron secret, 500 when none is configured; nothing polled", async () => {
    const runtime = vi.fn(() => null);
    expect((await handleTorrelumeBotPoll({ cronSecret: "s", runtime }, req())).status).toBe(401);
    expect((await handleTorrelumeBotPoll({ cronSecret: "s", runtime }, req("x"))).status).toBe(401);
    expect(
      (await handleTorrelumeBotPoll({ cronSecret: undefined, runtime }, req("s"))).status,
    ).toBe(500);
    expect(runtime).not.toHaveBeenCalled();
  });

  it("not configured: answers at once, the poller waits", async () => {
    const outcome = await handleTorrelumeBotPoll(
      { cronSecret: "s", runtime: () => null },
      req("s"),
    );
    expect(outcome).toMatchObject({ status: 200, body: { notConfigured: true } });
  });

  it("one poll at a time", async () => {
    const { rt, tg } = setup([]);
    const lock = { running: true };
    const outcome = await handleTorrelumeBotPoll(
      { cronSecret: "s", runtime: () => rt, lock },
      req("s"),
    );
    expect(outcome).toMatchObject({ status: 200, body: { busy: true } });
    expect(tg.calls).toHaveLength(0);
    lock.running = false;
    const ran = await handleTorrelumeBotPoll(
      { cronSecret: "s", runtime: () => rt, lock },
      req("s"),
    );
    expect(ran).toMatchObject({ status: 200, body: { updates: 0, handled: 0 } });
    expect(lock.running).toBe(false);
  });

  it("500 when the offset cannot be read; counts only in the answer", async () => {
    const failing = botDb({ failing: [{ table: "torrelume_bot_state", op: "select" }] });
    const rt: BotRuntime = { db: failing.db, config: CONFIG, fetch: telegramStub().fetch };
    const outcome = await handleTorrelumeBotPoll({ cronSecret: "s", runtime: () => rt }, req("s"));
    expect(outcome.status).toBe(500);
    expect(JSON.stringify(outcome.body)).not.toContain("123:bot");
  });
});
