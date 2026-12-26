/**
 * @vitest-environment node
 *
 * The calendar reminder cron (ADR-0023 D4) and the service helpers behind it, with
 * Telegram mocked through an injected fetch: no message ever leaves the machine.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { heartbeats } from "@/lib/mail/__fixtures__/outbox-db";
import { calendarRow, fakeCalendarDb } from "@/test/calendar-fake-db";

import type { CalendarEventRow } from "./mail";
import {
  eventEnd,
  handleCalendarRemindCron,
  reminderText,
  reminderWarning,
  type CalendarRemindDeps,
} from "./remind";
import { dueReminders, markReminded } from "./service";

const SECRET = "cron-secret-0123456789abcdef";
const NOW = new Date("2026-12-10T14:30:00.000Z"); // 14:30 Lisbon (winter, UTC+0)
const ID1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const ID2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const ID3 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";

let rows: CalendarEventRow[];
let telegramOk: boolean;
let fetchMock: ReturnType<typeof vi.fn>;

const dentist = (over: Partial<CalendarEventRow> = {}) =>
  calendarRow({
    id: ID1,
    title: "Dentista",
    location: "Lumeira",
    starts_at: "2026-12-10T15:00:00.000Z",
    ends_at: "2026-12-10T16:00:00.000Z",
    remind_at: "2026-12-10T14:30:00.000Z",
    ...over,
  });

function deps(over: Partial<CalendarRemindDeps> = {}): CalendarRemindDeps {
  return {
    cronSecret: SECRET,
    calendar: () => ({ db: fakeCalendarDb(rows).db }),
    telegram: { botToken: "123:abc", chatId: "42", fetch: fetchMock as never },
    now: () => NOW,
    ...over,
  };
}

const post = (secret: string | null = SECRET) =>
  new Request("http://localhost/api/cron/calendar-remind", {
    method: "POST",
    headers: secret === null ? {} : { "X-Cron-Secret": secret },
  });

const sentTexts = () =>
  fetchMock.mock.calls.map(([, init]) => (JSON.parse(String(init.body)) as { text: string }).text);

beforeEach(() => {
  rows = [];
  telegramOk = true;
  fetchMock = vi.fn(async () =>
    telegramOk
      ? new Response(JSON.stringify({ ok: true, result: { message_id: 9 } }), { status: 200 })
      : new Response(JSON.stringify({ ok: false, description: "Bad Gateway" }), { status: 502 }),
  );
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("handleCalendarRemindCron", () => {
  it("401s a wrong secret and 500s a missing one, before reading anything", async () => {
    rows.push(dentist());
    expect((await handleCalendarRemindCron(deps(), post("nope"))).status).toBe(401);
    expect((await handleCalendarRemindCron(deps(), post(null))).status).toBe(401);
    expect((await handleCalendarRemindCron(deps({ cronSecret: undefined }), post())).status).toBe(
      500,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rows[0]!.reminded_at).toBeNull();
  });

  it("send ok → one pt-PT message to Alex, then marked reminded", async () => {
    rows.push(dentist());
    const out = await handleCalendarRemindCron(deps(), post());
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ due: 1, sent: 1, failed: 0, expired: 0 });
    expect(sentTexts()).toEqual(["⏰ Daqui a 30 min: Dentista às 15:00 (Lumeira)"]);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("https://api.telegram.org/bot123:abc/sendMessage");
    expect(JSON.parse(String(init.body))).toMatchObject({ chat_id: "42" });
    expect(JSON.parse(String(init.body))).not.toHaveProperty("parse_mode");
    expect(rows[0]!.reminded_at).toBe(NOW.toISOString());
  });

  it("send fails → not marked, retried on the next run", async () => {
    rows.push(dentist());
    telegramOk = false;
    const out = await handleCalendarRemindCron(deps(), post());
    expect(out.body).toEqual({ due: 1, sent: 0, failed: 1, expired: 0 });
    expect(rows[0]!.reminded_at).toBeNull();

    telegramOk = true;
    const again = await handleCalendarRemindCron(deps(), post());
    expect(again.body).toMatchObject({ sent: 1 });
    expect(rows[0]!.reminded_at).not.toBeNull();
  });

  it.each([
    ["no bot token", { botToken: undefined, chatId: "42" }],
    ["no chat id", { botToken: "123:abc", chatId: "" }],
  ])("%s → says so once, whatever is waiting, and marks nothing", async (_name, telegram) => {
    rows.push(dentist(), dentist({ id: ID2 }), dentist({ id: ID3 }));
    const out = await handleCalendarRemindCron(
      deps({ telegram: { ...telegram, fetch: fetchMock as never } }),
      post(),
    );
    expect(out.status).toBe(200);
    expect(out.body).toEqual({ due: 0, sent: 0, failed: 0, expired: 0, notConfigured: true });
    expect(out.log).toMatchObject({ route: "cron.calendar-remind", notConfigured: true });
    expect(console.warn).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rows.every((row) => row.reminded_at === null)).toBe(true);
    // Set up in time, the waiting reminders still go.
    expect((await handleCalendarRemindCron(deps(), post())).body).toMatchObject({ sent: 3 });
  });

  it("skips what is already reminded, cancelled or not yet due", async () => {
    rows.push(
      dentist({ reminded_at: "2026-12-10T14:29:00.000Z" }),
      dentist({ id: ID2, status: "cancelled" }),
      dentist({ id: ID3, remind_at: "2026-12-10T14:31:00.000Z" }),
    );
    const out = await handleCalendarRemindCron(deps(), post());
    expect(out.body).toEqual({ due: 0, sent: 0, failed: 0, expired: 0 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an event already over is marked without a message (timer was down)", async () => {
    rows.push(
      dentist({
        starts_at: "2026-12-09T10:00:00.000Z",
        ends_at: "2026-12-09T11:00:00.000Z",
        remind_at: "2026-12-09T09:30:00.000Z",
      }),
    );
    const out = await handleCalendarRemindCron(deps(), post());
    expect(out.body).toEqual({ due: 1, sent: 0, failed: 0, expired: 1 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rows[0]!.reminded_at).not.toBeNull();
  });

  it("a second run sends nothing more (idempotent)", async () => {
    rows.push(dentist());
    await handleCalendarRemindCron(deps(), post());
    await handleCalendarRemindCron(deps(), post());
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a run that starts while another is still sending sends nothing (no double reminder)", async () => {
    // The timer's fetch gives up after 40 s but the route keeps going (50 reminders × a 5 s
    // Telegram timeout); the next minute's run must not pick up the rows the first has not
    // stamped yet.
    rows.push(dentist());
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = vi.fn(async () => {
      await gate;
      return new Response(JSON.stringify({ ok: true, result: { message_id: 9 } }), { status: 200 });
    });
    const d = deps({ telegram: { botToken: "123:abc", chatId: "42", fetch: slow as never } });
    const first = handleCalendarRemindCron(d, post());
    await vi.waitFor(() => expect(slow).toHaveBeenCalledTimes(1));
    const pending = handleCalendarRemindCron(d, post());
    release();
    const [done, second] = await Promise.all([first, pending]);
    expect(done.body).toEqual({ due: 1, sent: 1, failed: 0, expired: 0 });
    expect(second.status).toBe(200);
    expect(second.body).toEqual({ due: 0, sent: 0, failed: 0, expired: 0 });
    expect(slow).toHaveBeenCalledTimes(1);
    // …and once the first run is over, the next one works again.
    rows.push(dentist({ id: ID2 }));
    const third = await handleCalendarRemindCron(deps(), post());
    expect(third.body).toMatchObject({ sent: 1 });
  });
});

describe("eventEnd", () => {
  const allDay = (starts_at: string, ends_at: string) => ({
    starts_at,
    ends_at,
    all_day: true,
    timezone: "Europe/Lisbon",
  });

  it("an all-day event is over at the next local midnight, also on a clock-change day", () => {
    // 29 Mar 2026 has 23 hours in Lisbon: over at 30 Mar 00:00 WEST = 29 Mar 23:00Z.
    expect(eventEnd(allDay("2026-03-29T00:00:00.000Z", "2026-03-29T00:00:00.000Z"))).toEqual(
      new Date("2026-03-29T23:00:00.000Z"),
    );
    // 25 Oct 2026 has 25 hours: over at 26 Oct 00:00 WET = 26 Oct 00:00Z.
    expect(eventEnd(allDay("2026-10-24T23:00:00.000Z", "2026-10-24T23:00:00.000Z"))).toEqual(
      new Date("2026-10-26T00:00:00.000Z"),
    );
    expect(eventEnd(allDay("2026-12-10T00:00:00.000Z", "2026-12-10T00:00:00.000Z"))).toEqual(
      new Date("2026-12-11T00:00:00.000Z"),
    );
  });

  it("a timed event is over at ends_at", () => {
    expect(
      eventEnd({ ends_at: "2026-12-10T11:00:00.000Z", all_day: false, timezone: "Europe/Lisbon" }),
    ).toEqual(new Date("2026-12-10T11:00:00.000Z"));
  });
});

describe("reminderWarning", () => {
  const TELEGRAM = { TELEGRAM_BOT_TOKEN: "123:abc", TELEGRAM_ADMIN_CHAT_ID: "42" };
  const dbWith = (at: string | null) =>
    ({ from: () => heartbeats(new Map(at === null ? [] : [["calendar-remind", at]])) }) as never;
  beforeEach(() => vi.stubEnv("CRON_SECRET", "a-secret-that-is-long-enough"));
  afterEach(() => vi.unstubAllEnvs());

  it("is null only when Telegram is set up and the job has run lately", async () => {
    const beat = NOW.toISOString();
    expect(await reminderWarning(dbWith(beat), NOW, TELEGRAM)).toBeNull();
    expect(await reminderWarning(dbWith(beat), NOW, {})).toContain("Telegram");
    expect(await reminderWarning(dbWith(null), NOW, TELEGRAM)).toContain("calendar-remind");
  });
});

describe("reminderText", () => {
  const ev = (starts_at: string, over: Partial<CalendarEventRow> = {}) => ({
    title: "Dentista",
    location: null,
    all_day: false,
    timezone: "Europe/Lisbon",
    starts_at,
    ...over,
  });

  it("says the lead time from now, in Lisbon wall clock", () => {
    expect(reminderText(ev("2026-12-10T15:00:00.000Z"), NOW)).toBe(
      "⏰ Daqui a 30 min: Dentista às 15:00",
    );
    expect(reminderText(ev("2026-12-10T16:00:00.000Z"), NOW)).toBe(
      "⏰ Daqui a 1 h 30 min: Dentista às 16:00",
    );
    expect(reminderText(ev("2026-12-10T16:30:00.000Z"), NOW)).toBe(
      "⏰ Daqui a 2 h: Dentista às 16:30",
    );
    // Summer time: 15:00 UTC is 16:00 in Lisbon.
    const july = new Date("2027-07-01T14:30:00.000Z");
    expect(reminderText(ev("2027-07-01T15:00:00.000Z"), july)).toBe(
      "⏰ Daqui a 30 min: Dentista às 16:00",
    );
  });

  it("names tomorrow or the date, and says when it already started", () => {
    expect(reminderText(ev("2026-12-11T09:00:00.000Z"), NOW)).toContain("às 09:00 de amanhã");
    expect(reminderText(ev("2026-12-14T09:00:00.000Z"), NOW)).toContain("às 09:00 de 14/12");
    expect(reminderText(ev("2026-12-17T09:00:00.000Z"), NOW)).toBe(
      "⏰ Daqui a 7 dias: Dentista às 09:00 de 17/12",
    );
    expect(reminderText(ev("2026-12-10T14:25:00.000Z"), NOW)).toBe(
      "⏰ Agora: Dentista, começou às 14:25",
    );
  });

  it("all-day events say the day", () => {
    expect(
      reminderText(ev("2026-12-11T00:00:00.000Z", { all_day: true, title: "Feriado" }), NOW),
    ).toBe("⏰ Amanhã: Feriado (dia inteiro)");
  });
});

describe("dueReminders / markReminded", () => {
  it("dueReminders orders by remind_at and leaves out reminded and cancelled rows", async () => {
    rows.push(
      dentist({ id: ID2, remind_at: "2026-12-10T14:20:00.000Z" }),
      dentist({ id: ID1, remind_at: "2026-12-10T14:10:00.000Z" }),
      dentist({ id: ID3, remind_at: null }),
    );
    const res = await dueReminders(NOW, { db: fakeCalendarDb(rows).db });
    expect(res.ok && res.events.map((e) => e.id)).toEqual([ID1, ID2]);
  });

  it("markReminded is idempotent and respects a moved reminder", async () => {
    rows.push(dentist());
    const db = { db: fakeCalendarDb(rows).db, now: () => NOW };
    expect(await markReminded(ID1, { remindAt: "2026-12-10T14:00:00.000Z" }, db)).toEqual({
      ok: true,
      marked: false,
    });
    expect(await markReminded(ID1, { remindAt: "2026-12-10T14:30:00.000Z" }, db)).toEqual({
      ok: true,
      marked: true,
    });
    expect(await markReminded(ID1, {}, db)).toEqual({ ok: true, marked: false });
  });
});
