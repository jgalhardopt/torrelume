import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeCalendarDb } from "@/test/calendar-fake-db";

import { unfold } from "./ics";
import type { CalendarEventRow } from "./mail";
import {
  cancelEvent,
  createEvent,
  listEvents,
  resendInvite,
  updateEvent,
  type CalendarDeps,
} from "./service";

// ---- nodemailer is mocked: no SMTP connection is ever opened -------------------------------------
const mailer = vi.hoisted(() => ({ createTransport: vi.fn(), sendMail: vi.fn() }));
vi.mock("nodemailer", () => ({ createTransport: mailer.createTransport }));

type Row = CalendarEventRow;
const fakeDb = fakeCalendarDb;

// ---- fixtures --------------------------------------------------------------------------------------
const NOW = new Date("2026-12-07T12:00:00Z");
const PASS = "s3cret-pass-do-not-leak";
const ENV = {
  CALENDAR_SMTP_HOST: "smtp.example.com",
  CALENDAR_SMTP_PORT: "465",
  CALENDAR_SMTP_USER: "noreply@example.com",
  CALENDAR_SMTP_PASS: PASS,
  CALENDAR_FROM: "Agenda Example <noreply@example.com>",
  CALENDAR_INVITE_TO: "alex@example.com",
  NEXT_PUBLIC_SITE_URL: "https://app.example.com",
};

let rows: Row[];
let deps: Partial<CalendarDeps>;

beforeEach(() => {
  rows = [];
  deps = { db: fakeDb(rows).db, now: () => NOW };
  for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
  mailer.sendMail.mockReset().mockResolvedValue({ messageId: "<m1@example.com>" });
  mailer.createTransport.mockReset().mockReturnValue({ sendMail: mailer.sendMail });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const dentist = {
  title: "Dentista",
  location: "Lumeira",
  starts_at: "2026-12-10T10:00:00+00:00",
  ends_at: "2026-12-10T11:00:00+00:00",
};
const lastMessage = () =>
  mailer.sendMail.mock.calls.at(-1)![0] as { icalEvent: { method: string; content: string } };

describe("the event's UID", () => {
  it("is fixed at creation: a new site address or UID domain never changes it", async () => {
    vi.stubEnv("CALENDAR_UID_DOMAIN", "calendar.example.org");
    const created = await createEvent(dentist, "owner", deps);
    if (!created.ok) throw new Error("not created");
    const uid = `${created.event.id}@calendar.example.org`;
    expect(created.event.uid).toBe(uid);

    vi.stubEnv("CALENDAR_UID_DOMAIN", "");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://moved.example.net");
    await updateEvent(created.event.id, { title: "Dentista 2" }, "owner", deps);
    expect(lastMessage().icalEvent.content).toContain(`\r\nUID:${uid}\r\n`);
    await cancelEvent(created.event.id, "owner", deps);
    expect(lastMessage().icalEvent).toMatchObject({ method: "CANCEL" });
    expect(lastMessage().icalEvent.content).toContain(`\r\nUID:${uid}\r\n`);
  });
});

describe("createEvent", () => {
  it("saves the row, sends a REQUEST and records invite_status = sent", async () => {
    const res = await createEvent(dentist, "owner", deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.event).toMatchObject({
      title: "Dentista",
      sequence: 0,
      status: "scheduled",
      invite_status: "sent",
      invite_error: null,
      invite_sent_at: NOW.toISOString(),
      created_by: "owner",
      timezone: "Europe/Lisbon",
      starts_at: "2026-12-10T10:00:00.000Z",
    });
    expect(res.event.uid).toBe(`${res.event.id}@app.example.com`);
    expect(res.invite).toEqual({ ok: true, method: "REQUEST", messageId: "<m1@example.com>" });
    expect(rows).toHaveLength(1);

    expect(mailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: "smtp.example.com",
        port: 465,
        secure: true,
        auth: { user: "noreply@example.com", pass: PASS },
        connectionTimeout: 15_000,
        greetingTimeout: 15_000,
        socketTimeout: 15_000,
      }),
    );
    const msg = mailer.sendMail.mock.calls[0]![0];
    expect(msg).toMatchObject({
      from: { name: "Agenda Example", address: "noreply@example.com" },
      to: "alex@example.com",
      subject: "Convite: Dentista",
      icalEvent: { method: "REQUEST", filename: "invite.ics" },
    });
    expect(msg.attachments).toBeUndefined(); // icalEvent already attaches invite.ics
    expect(msg.text).toContain("Quando: quinta-feira, 10 de dezembro de 2026, 10:00–11:00");
    expect(msg.icalEvent.content).toContain(`\r\nUID:${res.event.uid}\r\nSEQUENCE:0\r\n`);
    expect(msg.icalEvent.content).toContain(
      'ORGANIZER;CN="Agenda Example":mailto:noreply@example.com',
    );
    expect(unfold(msg.icalEvent.content)).toContain(":mailto:alex@example.com\r\n");
    expect(msg.icalEvent.content).toContain("DTSTAMP:20261207T120000Z");
  });

  it("SMTP failure: the event is still saved, invite_status = failed, the password never leaks", async () => {
    mailer.sendMail.mockRejectedValue(
      Object.assign(new Error(`Invalid login: 535 5.7.8 auth failed for ${PASS}`), {
        code: "EAUTH",
      }),
    );
    const res = await createEvent(dentist, "atlas", deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(rows).toHaveLength(1);
    expect(res.event.invite_status).toBe("failed");
    expect(res.event.invite_error).toMatch(/^EAUTH: Invalid login/);
    expect(res.event.invite_error).not.toContain(PASS);
    expect(res.invite).toMatchObject({ ok: false, method: "REQUEST" });
    expect(JSON.stringify(res)).not.toContain(PASS);
    expect(rows[0]!.created_by).toBe("atlas");
  });

  it("what the mail server says is kept without addresses: other people read the row", async () => {
    mailer.sendMail.mockRejectedValue(
      new Error("550 5.1.1 <alex@example.com>: Recipient rejected (alex@example.com)"),
    );
    const res = await createEvent(dentist, "atlas", deps);
    expect(res.ok && res.event.invite_error).toMatch(/Recipient rejected/);
    expect(res.ok && res.event.invite_error).not.toContain("@");
  });

  it("missing env: clear failed status naming the variable, no transport, no throw", async () => {
    vi.stubEnv("CALENDAR_SMTP_PASS", "");
    vi.stubEnv("CALENDAR_INVITE_TO", "");
    const res = await createEvent(dentist, "owner", deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.event.invite_status).toBe("failed");
    expect(res.event.invite_error).toBe(
      "Configuração de e-mail em falta: CALENDAR_SMTP_PASS, CALENDAR_INVITE_TO",
    );
    expect(mailer.createTransport).not.toHaveBeenCalled();
  });

  it("validates times: end before start, a bare date on a timed event, bad zone, bad actor", async () => {
    const bad = [
      { ...dentist, ends_at: "2026-12-10T09:00:00+00:00" },
      { ...dentist, starts_at: "2026-12-10", ends_at: "2026-12-10" },
      { ...dentist, timezone: "Mars/Olympus" },
      { ...dentist, title: "a\nb" },
      { ...dentist, extra: 1 },
      { ...dentist, remind_at: "2026-12-10T10:30:00+00:00" },
    ];
    for (const input of bad) {
      const res = await createEvent(input, "owner", deps);
      expect(res.ok, JSON.stringify(input)).toBe(false);
      if (!res.ok) expect(res.error.code).toBe("validation_error");
    }
    expect((await createEvent(dentist, "Alex", deps)).ok).toBe(false);
    expect(rows).toHaveLength(0);
    expect(mailer.sendMail).not.toHaveBeenCalled();
  });

  it("all-day from dates: Lisbon midnights (23:00Z in summer), inclusive last day, DATE values", async () => {
    const res = await createEvent(
      { title: "Férias", starts_at: "2026-07-01", ends_at: "2026-07-03", all_day: true },
      "owner",
      deps,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.event.starts_at).toBe("2026-06-30T23:00:00.000Z");
    expect(res.event.ends_at).toBe("2026-07-02T23:00:00.000Z");
    const ics = lastMessage().icalEvent.content;
    expect(ics).toContain("DTSTART;VALUE=DATE:20260701\r\nDTEND;VALUE=DATE:20260704\r\n");
  });

  it("remind_minutes_before sets remind_at and the invite's VALARM", async () => {
    const res = await createEvent({ ...dentist, remind_minutes_before: 30 }, "owner", deps);
    if (!res.ok) throw new Error(res.error.message);
    expect(res.event.remind_at).toBe("2026-12-10T09:30:00.000Z");
    expect(lastMessage().icalEvent.content).toContain("TRIGGER:-PT30M");
  });
});

describe("a project or task that does not exist", () => {
  const P = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1";
  const GONE = "cccccccc-cccc-4ccc-8ccc-ccccccccccc1";

  it("is a validation error on create and on edit (not a database failure), nothing mailed", async () => {
    deps = { db: fakeDb(rows, { projects: [P], tasks: [] }).db, now: () => NOW };
    const bad = await createEvent({ ...dentist, project_id: GONE }, "atlas", deps);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error.code).toBe("validation_error");
    const badTask = await createEvent({ ...dentist, task_id: GONE }, "atlas", deps);
    if (!badTask.ok) expect(badTask.error.code).toBe("validation_error");
    expect(badTask.ok).toBe(false);

    const ok = await createEvent({ ...dentist, project_id: P }, "atlas", deps);
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    const edit = await updateEvent(ok.event.id, { project_id: GONE }, "atlas", deps);
    expect(edit.ok).toBe(false);
    if (!edit.ok) expect(edit.error.code).toBe("validation_error");
    expect(mailer.sendMail).toHaveBeenCalledTimes(1);
  });
});

describe("updateEvent", () => {
  it("an invite-relevant change bumps the sequence and mails a REQUEST again", async () => {
    const created = await createEvent(dentist, "owner", deps);
    if (!created.ok) throw new Error();
    const res = await updateEvent(
      created.event.id,
      { starts_at: "2026-12-10T14:00:00Z", ends_at: "2026-12-10T15:00:00Z" },
      "atlas",
      deps,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.event.sequence).toBe(1);
    expect(res.event.invite_status).toBe("sent");
    expect(mailer.sendMail).toHaveBeenCalledTimes(2);
    const ics = lastMessage().icalEvent.content;
    expect(ics).toContain(`UID:${created.event.uid}\r\nSEQUENCE:1\r\n`);
    expect(ics).toContain("DTSTART;TZID=Europe/Lisbon:20261210T140000");

    const again = await updateEvent(
      created.event.id,
      { title: "Dentista (Dr. Silva)" },
      "owner",
      deps,
    );
    if (!again.ok) throw new Error();
    expect(again.event.sequence).toBe(2);
    expect(lastMessage().icalEvent.content).toContain("SEQUENCE:2");
  });

  it("a reminder-only change sends nothing, keeps the sequence and re-arms the reminder", async () => {
    const created = await createEvent({ ...dentist, remind_minutes_before: 15 }, "owner", deps);
    if (!created.ok) throw new Error();
    rows[0]!.reminded_at = "2026-12-10T09:45:00.000Z";
    const res = await updateEvent(
      created.event.id,
      { remind_at: "2026-12-10T08:00:00Z" },
      "owner",
      deps,
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.invite).toBeNull();
    expect(res.event.sequence).toBe(0);
    expect(res.event.remind_at).toBe("2026-12-10T08:00:00.000Z");
    expect(res.event.reminded_at).toBeNull();
    expect(mailer.sendMail).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["earlier", "2026-12-10T08:00:00Z", "2026-12-10T09:00:00Z", "2026-12-10T07:45:00.000Z"],
    ["later", "2026-12-11T16:00:00Z", "2026-12-11T17:00:00Z", "2026-12-11T15:45:00.000Z"],
  ])(
    "moving the start %s moves the reminder with it and re-arms it",
    async (_, starts_at, ends_at, remind) => {
      const created = await createEvent({ ...dentist, remind_minutes_before: 15 }, "owner", deps);
      if (!created.ok) throw new Error();
      rows[0]!.reminded_at = "2026-12-10T09:45:00.000Z";
      const res = await updateEvent(created.event.id, { starts_at, ends_at }, "atlas", deps);
      if (!res.ok) throw new Error(res.error.message);
      expect(res.event.remind_at).toBe(remind);
      expect(res.event.reminded_at).toBeNull();
      expect(res.event.sequence).toBe(1);
    },
  );

  it("refuses a cancelled event, an unknown id and an empty patch", async () => {
    const created = await createEvent(dentist, "owner", deps);
    if (!created.ok) throw new Error();
    await cancelEvent(created.event.id, "owner", deps);
    const res = await updateEvent(created.event.id, { title: "x" }, "owner", deps);
    expect(res.ok ? null : res.error.code).toBe("cancelled");
    const missing = await updateEvent(
      "6b0a6d4e-3a1c-4b8e-9f00-000000000000",
      { title: "x" },
      "owner",
      deps,
    );
    expect(missing.ok ? null : missing.error.code).toBe("not_found");
    const empty = await updateEvent(created.event.id, {}, "owner", deps);
    expect(empty.ok ? null : empty.error.code).toBe("validation_error");
  });
});

describe("cancelEvent", () => {
  it("cancels: status cancelled, sequence + 1, mails a CANCEL; a second cancel mails nothing", async () => {
    const created = await createEvent(dentist, "owner", deps);
    if (!created.ok) throw new Error();
    const res = await cancelEvent(created.event.id, "atlas", deps);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.event).toMatchObject({ status: "cancelled", sequence: 1, invite_status: "sent" });
    const msg = mailer.sendMail.mock.calls.at(-1)![0];
    expect(msg.subject).toBe("Cancelado: Dentista");
    expect(msg.icalEvent.method).toBe("CANCEL");
    expect(msg.icalEvent.content).toContain("METHOD:CANCEL");
    expect(msg.icalEvent.content).toContain(`UID:${created.event.uid}\r\nSEQUENCE:1\r\n`);
    expect(msg.icalEvent.content).toContain("STATUS:CANCELLED");

    const twice = await cancelEvent(created.event.id, "atlas", deps);
    expect(twice).toMatchObject({ ok: true, invite: null });
    expect(mailer.sendMail).toHaveBeenCalledTimes(2);
    expect(rows[0]!.sequence).toBe(1);
  });

  it("a failed CANCEL keeps the cancellation and says why", async () => {
    const created = await createEvent(dentist, "owner", deps);
    if (!created.ok) throw new Error();
    mailer.sendMail.mockRejectedValueOnce(new Error("Connection timeout"));
    const res = await cancelEvent(created.event.id, "owner", deps);
    if (!res.ok) throw new Error();
    expect(res.event).toMatchObject({
      status: "cancelled",
      invite_status: "failed",
      invite_error: "Connection timeout",
    });

    const retry = await resendInvite(created.event.id, "owner", deps);
    if (!retry.ok) throw new Error();
    expect(retry.invite?.method).toBe("CANCEL");
    expect(retry.event).toMatchObject({ invite_status: "sent", invite_error: null, sequence: 1 });
  });
});

describe("listEvents", () => {
  it("defaults to today (Lisbon) + 14 days, by start, cancelled only on request", async () => {
    const a = await createEvent(dentist, "owner", deps);
    const b = await createEvent(
      {
        ...dentist,
        title: "Cedo",
        starts_at: "2026-12-08T08:00:00Z",
        ends_at: "2026-12-08T09:00:00Z",
      },
      "owner",
      deps,
    );
    await createEvent(
      {
        ...dentist,
        title: "Longe",
        starts_at: "2027-02-01T08:00:00Z",
        ends_at: "2027-02-01T09:00:00Z",
      },
      "owner",
      deps,
    );
    if (!a.ok || !b.ok) throw new Error();
    await cancelEvent(a.event.id, "owner", deps);

    const list = await listEvents({}, deps);
    if (!list.ok) throw new Error();
    expect(list.events.map((e) => e.title)).toEqual(["Cedo"]);

    const all = await listEvents({ includeCancelled: true }, deps);
    if (!all.ok) throw new Error();
    expect(all.events.map((e) => e.title)).toEqual(["Cedo", "Dentista"]);
  });

  it("keeps an all-day event whose last day starts at `from`; refuses a window over 92 days", async () => {
    await createEvent(
      { title: "Feriado", starts_at: "2026-12-08", ends_at: "2026-12-08", all_day: true },
      "owner",
      deps,
    );
    const day = await listEvents({ from: "2026-12-08", to: "2026-12-09" }, deps);
    if (!day.ok) throw new Error();
    expect(day.events.map((e) => e.title)).toEqual(["Feriado"]);

    const wide = await listEvents({ from: "2026-01-01", to: "2026-06-01" }, deps);
    expect(wide.ok ? null : wide.error.code).toBe("validation_error");
  });
  it('a `from` later in the day still lists that day\'s all-day events (Atlas: "from now")', async () => {
    await createEvent(
      { title: "Feriado", starts_at: "2026-12-08", ends_at: "2026-12-08", all_day: true },
      "owner",
      deps,
    );
    await createEvent(
      { title: "Ontem", starts_at: "2026-12-07", ends_at: "2026-12-07", all_day: true },
      "owner",
      deps,
    );
    // Summer: the stored midnight is 23:00Z the day before.
    await createEvent(
      { title: "Verão", starts_at: "2027-07-01", ends_at: "2027-07-02", all_day: true },
      "owner",
      deps,
    );
    const now = await listEvents({ from: "2026-12-08T15:00:00+00:00" }, deps);
    if (!now.ok) throw new Error();
    expect(now.events.map((e) => e.title)).toEqual(["Feriado"]);

    const lateOnLastDay = await listEvents({ from: "2027-07-02T22:30:00+00:00" }, deps);
    if (!lateOnLastDay.ok) throw new Error();
    expect(lateOnLastDay.events.map((e) => e.title)).toEqual(["Verão"]);
    const afterIt = await listEvents({ from: "2027-07-02T23:00:00+00:00" }, deps);
    if (!afterIt.ok) throw new Error();
    expect(afterIt.events).toEqual([]);
  });
});
