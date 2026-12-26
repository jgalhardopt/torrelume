import { describe, expect, it } from "vitest";

import {
  buildInvite,
  escapeText,
  foldLine,
  LISBON_VTIMEZONE,
  unfold,
  type BuildInviteInput,
} from "./ics";
import { zoneOffsetMs } from "./time";

const UID = "0b9f3c1e-1111-4222-8333-444455556666@app.example.com";
const base = {
  uid: UID,
  organizer: { email: "noreply@example.com", name: "Agenda Example" },
  attendee: { email: "alex@example.com" },
  dtstamp: "2026-12-07T12:00:00Z",
} as const;

const crlf = (lines: string[]): string => lines.join("\r\n") + "\r\n";

const HEAD = (method: string) => [
  "BEGIN:VCALENDAR",
  "PRODID:-//Torrelume//Calendar//PT",
  "VERSION:2.0",
  "CALSCALE:GREGORIAN",
  `METHOD:${method}`,
];
const PARTIES = [
  'ORGANIZER;CN="Agenda Example":mailto:noreply@example.com',
  "ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:alex@e",
  " xample.com",
];

const timed: BuildInviteInput = {
  ...base,
  method: "REQUEST",
  sequence: 0,
  title: "Reunião com o contabilista",
  descriptionText: "Levar as 2 faturas",
  url: "https://app.example.com/?project=p1&task=t1",
  location: "Lumeira",
  // 10:00–11:30 in Lisbon summer time (WEST, +01:00)
  startsAt: "2026-07-10T09:00:00Z",
  endsAt: "2026-07-10T10:30:00Z",
  allDay: false,
  timezone: "Europe/Lisbon",
  remindMinutesBefore: 15,
};

describe("buildInvite — golden", () => {
  it("REQUEST, timed, Lisbon: VTIMEZONE + TZID local times, VALARM", () => {
    expect(buildInvite(timed)).toBe(
      crlf([
        ...HEAD("REQUEST"),
        ...LISBON_VTIMEZONE,
        "BEGIN:VEVENT",
        `UID:${UID}`,
        "SEQUENCE:0",
        "DTSTAMP:20261207T120000Z",
        "DTSTART;TZID=Europe/Lisbon:20260710T100000",
        "DTEND;TZID=Europe/Lisbon:20260710T113000",
        "SUMMARY:Reunião com o contabilista",
        "DESCRIPTION:Levar as 2 faturas\\n\\nhttps://app.example.com/?project=p1&task=",
        " t1",
        "LOCATION:Lumeira",
        "URL:https://app.example.com/?project=p1&task=t1",
        ...PARTIES,
        "STATUS:CONFIRMED",
        "TRANSP:OPAQUE",
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        "DESCRIPTION:Reunião com o contabilista",
        "TRIGGER:-PT15M",
        "END:VALARM",
        "END:VEVENT",
        "END:VCALENDAR",
      ]),
    );
  });

  it("REQUEST, all-day: VALUE=DATE in the event's zone, exclusive DTEND, no VTIMEZONE", () => {
    // 1–2 July, inclusive: Lisbon midnight in summer is 23:00Z the day before.
    const out = buildInvite({
      ...base,
      method: "REQUEST",
      sequence: 0,
      title: "Feriado",
      startsAt: "2026-06-30T23:00:00Z",
      endsAt: "2026-07-01T23:00:00Z",
      allDay: true,
      timezone: "Europe/Lisbon",
    });
    expect(out).toBe(
      crlf([
        ...HEAD("REQUEST"),
        "BEGIN:VEVENT",
        `UID:${UID}`,
        "SEQUENCE:0",
        "DTSTAMP:20261207T120000Z",
        "DTSTART;VALUE=DATE:20260701",
        "DTEND;VALUE=DATE:20260703",
        "SUMMARY:Feriado",
        ...PARTIES,
        "STATUS:CONFIRMED",
        "TRANSP:TRANSPARENT",
        "END:VEVENT",
        "END:VCALENDAR",
      ]),
    );
  });

  it("all-day, one day (ends_at = starts_at) → DTEND is the next day", () => {
    const out = buildInvite({
      ...base,
      method: "REQUEST",
      sequence: 0,
      title: "Natal",
      startsAt: "2026-12-25T00:00:00Z",
      endsAt: "2026-12-25T00:00:00Z",
      allDay: true,
      timezone: "Europe/Lisbon",
    });
    expect(out).toContain("\r\nDTSTART;VALUE=DATE:20261225\r\nDTEND;VALUE=DATE:20261226\r\n");
  });

  it("CANCEL: same UID, sequence as given, STATUS:CANCELLED, no VALARM", () => {
    expect(buildInvite({ ...timed, method: "CANCEL", sequence: 3 })).toBe(
      crlf([
        ...HEAD("CANCEL"),
        ...LISBON_VTIMEZONE,
        "BEGIN:VEVENT",
        `UID:${UID}`,
        "SEQUENCE:3",
        "DTSTAMP:20261207T120000Z",
        "DTSTART;TZID=Europe/Lisbon:20260710T100000",
        "DTEND;TZID=Europe/Lisbon:20260710T113000",
        "SUMMARY:Reunião com o contabilista",
        "DESCRIPTION:Levar as 2 faturas\\n\\nhttps://app.example.com/?project=p1&task=",
        " t1",
        "LOCATION:Lumeira",
        "URL:https://app.example.com/?project=p1&task=t1",
        ...PARTIES,
        "STATUS:CANCELLED",
        "TRANSP:OPAQUE",
        "END:VEVENT",
        "END:VCALENDAR",
      ]),
    );
  });

  it("update: REQUEST again with sequence 2 and the new time (winter, WET = UTC)", () => {
    const out = buildInvite({
      ...timed,
      sequence: 2,
      startsAt: "2026-12-10T15:00:00Z",
      endsAt: "2026-12-10T16:00:00Z",
      remindMinutesBefore: null,
    });
    expect(out).toContain(`\r\nUID:${UID}\r\nSEQUENCE:2\r\n`);
    expect(out).toContain(
      "\r\nDTSTART;TZID=Europe/Lisbon:20261210T150000\r\nDTEND;TZID=Europe/Lisbon:20261210T160000\r\n",
    );
    expect(out).toContain("\r\nMETHOD:REQUEST\r\n");
    expect(out).not.toContain("VALARM");
  });

  it("another zone is written in UTC, without TZID or VTIMEZONE", () => {
    const out = buildInvite({ ...timed, timezone: "America/New_York" });
    expect(out).toContain("\r\nDTSTART:20260710T090000Z\r\nDTEND:20260710T103000Z\r\n");
    expect(out).not.toContain("TZID");
    expect(out).not.toContain("VTIMEZONE");
  });

  it("the repeated hour of 25 Oct: a time in its second pass is written in UTC, not as a TZID time", () => {
    // 00:30Z is 01:30 WEST, 01:30Z is 01:30 WET: the same wall clock. RFC 5545 §3.3.5 reads a
    // repeated TZID time as its FIRST pass, so DTEND;TZID=…:013000 would equal DTSTART.
    const out = unfold(
      buildInvite({
        ...timed,
        startsAt: "2026-10-25T00:30:00Z",
        endsAt: "2026-10-25T01:30:00Z",
      }),
    );
    expect(out).toContain("DTSTART;TZID=Europe/Lisbon:20261025T013000\r\n");
    expect(out).toContain("DTEND:20261025T013000Z\r\n");
    // The hour around it keeps the TZID form.
    const normal = unfold(
      buildInvite({ ...timed, startsAt: "2026-10-25T02:00:00Z", endsAt: "2026-10-25T03:00:00Z" }),
    );
    expect(normal).toContain("DTSTART;TZID=Europe/Lisbon:20261025T020000\r\n");
    expect(normal).toContain("DTEND;TZID=Europe/Lisbon:20261025T030000\r\n");
  });

  it("VTIMEZONE only when a timed Lisbon event needs it", () => {
    expect(buildInvite(timed)).toContain("BEGIN:VTIMEZONE");
    expect(buildInvite({ ...timed, timezone: "UTC" })).not.toContain("VTIMEZONE");
    expect(buildInvite({ ...timed, allDay: true })).not.toContain("VTIMEZONE");
  });
});

describe("escaping", () => {
  it("escapes backslash, semicolon, comma and every newline form", () => {
    expect(escapeText("a\\b;c,d\ne\r\nf\rg")).toBe("a\\\\b\\;c\\,d\\ne\\nf\\ng");
  });

  it("escapes SUMMARY, DESCRIPTION and LOCATION; quotes CN and drops DQUOTE from it", () => {
    const out = unfold(
      buildInvite({
        ...timed,
        title: "Café; reunião, notas",
        descriptionText: "Linha 1\nLinha 2 \\ fim",
        location: "Rua A, 1; Lumeira",
        url: null,
        organizer: { email: "noreply@example.com", name: 'Agenda "Ex"ample; Lumeira' },
      }),
    );
    expect(out).toContain("\r\nSUMMARY:Café\\; reunião\\, notas\r\n");
    expect(out).toContain("\r\nDESCRIPTION:Linha 1\\nLinha 2 \\\\ fim\r\n");
    expect(out).toContain("\r\nLOCATION:Rua A\\, 1\\; Lumeira\r\n");
    expect(out).toContain(
      '\r\nORGANIZER;CN="Agenda Example; Lumeira":mailto:noreply@example.com\r\n',
    );
    expect(out).not.toContain("URL:");
  });

  it("refuses whitespace in a UID or an address (header injection)", () => {
    expect(() => buildInvite({ ...timed, uid: "a b@x" })).toThrow(/uid/);
    expect(() => buildInvite({ ...timed, attendee: { email: "a@x.example\r\nBCC:b@y" } })).toThrow(
      /e-mail/,
    );
  });
});

describe("folding", () => {
  const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
  const enc = new TextEncoder();

  it("folds long pt-PT text with accents and emoji: ≤ 75 octets per line, valid UTF-8, unfolds back", () => {
    const title = "Ação: café com a equipa — revisão do orçamento 🎉🚀 e próximos passos 👍🏽 "
      .repeat(4)
      .trim();
    const description = "Descrição longa: çãõéíú ".repeat(20);
    const out = buildInvite({ ...timed, title, descriptionText: description });

    expect(out.endsWith("\r\n")).toBe(true);
    expect(out.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/); // CRLF only, no bare CR or LF
    const lines = out.slice(0, -2).split("\r\n");
    for (const line of lines) {
      const bytes = enc.encode(line);
      expect(bytes.length).toBeLessThanOrEqual(75);
      expect(() => strictUtf8.decode(bytes)).not.toThrow(); // no multibyte char split across lines
    }
    expect(lines.some((l) => l.startsWith(" "))).toBe(true);
    const unfolded = unfold(out);
    expect(unfolded).toContain(`\r\nSUMMARY:${escapeText(title)}\r\n`);
    expect(unfolded).toContain(`\r\nDESCRIPTION:${escapeText(description.trim())}\\n\\nhttps://`);
  });

  it("cuts between code points, counting bytes: a 4-byte emoji is never split", () => {
    const line = "SUMMARY:" + "🎉".repeat(30); // 8 + 120 bytes
    const folded = foldLine(line);
    const parts = folded.split("\r\n");
    expect(enc.encode(parts[0]!).length).toBe(72); // 8 + 16 × 4; a 17th would make 76
    for (const p of parts) expect(enc.encode(p).length).toBeLessThanOrEqual(75);
    expect(unfold(folded)).toBe(line);
  });

  it("leaves a 75-octet line alone and folds a 76-octet one", () => {
    expect(foldLine("X".repeat(75))).toBe("X".repeat(75));
    expect(foldLine("X".repeat(76))).toBe("X".repeat(75) + "\r\n X");
  });
});

describe("LISBON_VTIMEZONE matches the runtime's tz data", () => {
  // The RRULEs say: last Sunday of March and of October, both at 01:00 UTC. Check ICU agrees.
  const lastSunday = (year: number, month: number): number => {
    const d = new Date(Date.UTC(year, month, 0)); // last day of `month` (1-based)
    return d.getUTCDate() - d.getUTCDay();
  };
  it.each([2026, 2027, 2028, 2030, 2035])("%i", (year) => {
    const march = lastSunday(year, 3);
    const october = lastSunday(year, 10);
    const at = (m: number, d: number, h: number, min: number) =>
      new Date(Date.UTC(year, m - 1, d, h, min));
    expect(zoneOffsetMs(at(3, march, 0, 59), "Europe/Lisbon")).toBe(0);
    expect(zoneOffsetMs(at(3, march, 1, 0), "Europe/Lisbon")).toBe(3_600_000);
    expect(zoneOffsetMs(at(10, october, 0, 59), "Europe/Lisbon")).toBe(3_600_000);
    expect(zoneOffsetMs(at(10, october, 1, 0), "Europe/Lisbon")).toBe(0);
  });
});
