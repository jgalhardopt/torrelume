import { createTransport } from "nodemailer";
import { describe, expect, it } from "vitest";

import { calendarMailConfig, parseMailbox } from "./env";
import {
  describeSendError,
  describeWhen,
  eventUrl,
  sendInvite,
  type CalendarEventRow,
  type InviteTransport,
} from "./mail";
import { zonedMidnight } from "./time";

// Real Nodemailer, stream transport: the MIME message is built in memory, nothing is sent.
const ENV = {
  CALENDAR_SMTP_HOST: "smtp.example.com",
  CALENDAR_SMTP_PORT: "465",
  CALENDAR_SMTP_USER: "noreply@example.com",
  CALENDAR_SMTP_PASS: "not-a-real-password",
  CALENDAR_FROM: "Agenda Example <noreply@example.com>",
  CALENDAR_INVITE_TO: "alex@example.com",
  NEXT_PUBLIC_SITE_URL: "https://torrelume.example.test/",
};

const event: CalendarEventRow = {
  id: "0b9f3c1e-1111-4222-8333-444455556666",
  uid: "0b9f3c1e-1111-4222-8333-444455556666@app.example.com",
  sequence: 0,
  title: "Reunião com o contabilista",
  description_md: "Levar faturas",
  location: "Lumeira",
  starts_at: "2026-12-10T10:00:00+00:00",
  ends_at: "2026-12-10T11:00:00+00:00",
  all_day: false,
  timezone: "Europe/Lisbon",
  remind_at: null,
  reminded_at: null,
  status: "scheduled",
  invite_status: "pending",
  invite_error: null,
  invite_sent_at: null,
  project_id: "10000000-0000-4000-8000-000000000001",
  task_id: null,
  created_by: "owner",
  created_at: "2026-12-07T12:00:00+00:00",
  updated_at: "2026-12-07T12:00:00+00:00",
};

async function compose(method: "REQUEST" | "CANCEL") {
  let raw = "";
  const transport = (): InviteTransport => {
    const t = createTransport({ streamTransport: true, buffer: true, newline: "windows" });
    return {
      async sendMail(message) {
        const info = await t.sendMail(message);
        raw = (info.message as Buffer).toString("utf8");
        return { messageId: info.messageId };
      },
    };
  };
  const result = await sendInvite(event, method, {
    env: ENV,
    now: new Date("2026-12-07T12:00:00Z"),
    transport,
  });
  return { result, raw };
}

describe("sendInvite — the MIME message (stream transport, no network)", () => {
  it("text/plain + text/calendar;method=REQUEST + exactly one invite.ics attachment", async () => {
    const { result, raw } = await compose("REQUEST");
    expect(result.ok).toBe(true);
    expect(raw).toMatch(/^From: Agenda Example <noreply@example\.com>\r$/m);
    expect(raw).toMatch(/^To: alex@example\.com\r$/m);
    expect(raw).toMatch(/^Subject: =\?UTF-8\?Q\?Convite=3A_Reuni=C3=A3o_com_o_/m);
    expect(raw).toMatch(/Content-Type: text\/plain; charset=utf-8/);
    expect(raw).toMatch(/Content-Type: text\/calendar; charset=utf-8; method=REQUEST/);
    expect(raw.match(/filename=invite\.ics/g)).toHaveLength(1);
    expect(raw).toMatch(/Content-Type: application\/ics; name=invite\.ics/);
  });

  it("CANCEL: method=CANCEL in the calendar part", async () => {
    const { result, raw } = await compose("CANCEL");
    expect(result).toMatchObject({ ok: true, method: "CANCEL" });
    expect(raw).toMatch(/method=CANCEL/);
    expect(raw).toMatch(/^Subject: =\?UTF-8\?Q\?Cancelado=3A_/m);
  });
});

describe("env", () => {
  it("parses the six variables; 465 is implicit TLS", () => {
    const cfg = calendarMailConfig(ENV);
    expect(cfg).toEqual({
      ok: true,
      config: {
        host: "smtp.example.com",
        port: 465,
        secure: true,
        user: "noreply@example.com",
        pass: "not-a-real-password",
        from: { email: "noreply@example.com", name: "Agenda Example" },
        inviteTo: { email: "alex@example.com", name: null },
      },
    });
    const starttls = calendarMailConfig({ ...ENV, CALENDAR_SMTP_PORT: "587" });
    expect(starttls.ok && starttls.config.secure).toBe(false);
  });

  it("names what is missing or invalid, never a value", () => {
    expect(calendarMailConfig({})).toEqual({
      ok: false,
      error:
        "Configuração de e-mail em falta: CALENDAR_SMTP_HOST, CALENDAR_SMTP_PORT, CALENDAR_SMTP_USER, CALENDAR_SMTP_PASS, CALENDAR_FROM, CALENDAR_INVITE_TO",
    });
    const bad = calendarMailConfig({
      ...ENV,
      CALENDAR_SMTP_PORT: "smtp",
      CALENDAR_INVITE_TO: "not an address",
    });
    expect(bad).toEqual({
      ok: false,
      error: "Configuração de e-mail inválida: CALENDAR_SMTP_PORT",
    });
    const badTo = calendarMailConfig({ ...ENV, CALENDAR_INVITE_TO: "not an address" });
    expect(badTo).toEqual({
      ok: false,
      error: "Configuração de e-mail inválida: CALENDAR_INVITE_TO",
    });
  });

  it("parseMailbox", () => {
    expect(parseMailbox('"Agenda Example" <noreply@example.com>')).toEqual({
      email: "noreply@example.com",
      name: "Agenda Example",
    });
    expect(parseMailbox("a@b.example")).toEqual({ email: "a@b.example", name: null });
    expect(parseMailbox("Nome <a b@c.example>")).toBeNull();
  });
});

describe("helpers", () => {
  it("describeSendError: code + message, one line, password scrubbed, capped", () => {
    const err = Object.assign(new Error("535 auth\nfailed hunter22"), { code: "EAUTH" });
    expect(describeSendError(err, "hunter22")).toBe("EAUTH: 535 auth failed ***");
    expect(describeSendError("x".repeat(900)).length).toBe(500);
  });

  it("eventUrl: task, project, agenda; none without a site", () => {
    expect(eventUrl({ project_id: "p", task_id: "t" }, ENV)).toBe(
      "https://torrelume.example.test/?project=p&task=t",
    );
    expect(eventUrl({ project_id: "p", task_id: null }, ENV)).toBe(
      "https://torrelume.example.test/?project=p",
    );
    expect(eventUrl({ project_id: null, task_id: null }, ENV)).toBe(
      "https://torrelume.example.test/calendario",
    );
    expect(eventUrl({ project_id: "p", task_id: "t" }, {})).toBeNull();
  });

  it("describeWhen in pt-PT, all-day inclusive", () => {
    expect(describeWhen(event)).toBe("quinta-feira, 10 de dezembro de 2026, 10:00–11:00");
    const allDay = {
      ...event,
      all_day: true,
      starts_at: zonedMidnight("2026-07-01", "Europe/Lisbon").toISOString(),
      ends_at: zonedMidnight("2026-07-03", "Europe/Lisbon").toISOString(),
    };
    expect(describeWhen(allDay)).toBe(
      "de quarta-feira, 1 de julho de 2026 a sexta-feira, 3 de julho de 2026 (dia inteiro)",
    );
  });

  it("zonedMidnight: Lisbon summer and winter", () => {
    expect(zonedMidnight("2026-07-01", "Europe/Lisbon").toISOString()).toBe(
      "2026-06-30T23:00:00.000Z",
    );
    expect(zonedMidnight("2026-12-25", "Europe/Lisbon").toISOString()).toBe(
      "2026-12-25T00:00:00.000Z",
    );
    expect(zonedMidnight("2026-03-29", "Europe/Lisbon").toISOString()).toBe(
      "2026-03-29T00:00:00.000Z",
    );
    expect(zonedMidnight("2026-10-25", "Europe/Lisbon").toISOString()).toBe(
      "2026-10-24T23:00:00.000Z",
    );
  });
});
