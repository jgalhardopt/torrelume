import { afterEach, describe, expect, it, vi } from "vitest";

import { Constants } from "@/lib/db/types";
import { apiScopeValues } from "@/lib/contracts/common";

import {
  AGENT_KIND_LABEL,
  API_SCOPE_LABEL,
  ASSIGNEE_TYPE_LABEL,
  MANDATE_CAPABILITY_LABEL,
  MANDATE_ROLE_LABEL,
  MANDATE_STATUS_LABEL,
  PROJECT_PHASE_LABEL,
  PROJECT_STATUS_LABEL,
  SENTINEL_ACTION_LABEL,
  TASK_ORIGIN_LABEL,
  TASK_STATUS_LABEL,
  USAGE_OUTCOME_LABEL,
  actorLabel,
  apiKeyState,
  eventLabel,
  isKnownEventType,
  dayKey,
  formatDate,
  formatDateShort,
  formatDateTime,
  formatDateTimeShort,
  formatDay,
  formatDeadline,
  formatHours,
  formatMoney,
  formatNumber,
  formatRelative,
  formatSpan,
  formatTime,
  humanizeEnum,
  statusLabel,
  statusMeta,
  STATUS_META,
} from "./index";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/* -------------------------------------------------------------------------- */
/* Dates                                                                      */
/* -------------------------------------------------------------------------- */

describe("formatDateTime", () => {
  it("writes '13 nov 2026, 13:05' in Lisbon (winter: UTC+0)", () => {
    expect(formatDateTime("2026-11-13T13:05:00.000Z")).toBe("13 nov 2026, 13:05");
  });

  it("follows Lisbon summer time (UTC+1)", () => {
    expect(formatDateTime("2026-07-01T12:00:00.000Z")).toBe("1 jul 2026, 13:00");
  });

  it("uses the Lisbon calendar day, not the UTC one, across midnight", () => {
    // 23:30 UTC on 30 June is 00:30 on 1 July in Lisbon.
    expect(formatDateTime("2026-06-30T23:30:00.000Z")).toBe("1 jul 2026, 00:30");
  });

  it("takes a Date or an epoch number as well as an ISO string", () => {
    const at = new Date("2026-02-03T09:07:00.000Z");
    expect(formatDateTime(at)).toBe("3 fev 2026, 09:07");
    expect(formatDateTime(at.getTime())).toBe("3 fev 2026, 09:07");
  });

  it("returns an em dash for nothing or garbage, never 'Invalid Date'", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime(undefined)).toBe("—");
    expect(formatDateTime("")).toBe("—");
    expect(formatDateTime("not a date")).toBe("—");
  });

  it("names every month in pt-PT, without ICU's trailing dot", () => {
    const months = Array.from(
      { length: 12 },
      (_, index) => formatDate(new Date(Date.UTC(2026, index, 15, 12))).split(" ")[1],
    );
    expect(months).toEqual([
      "jan",
      "fev",
      "mar",
      "abr",
      "mai",
      "jun",
      "jul",
      "ago",
      "set",
      "out",
      "nov",
      "dez",
    ]);
  });
});

describe("formatDate / formatTime", () => {
  it("splits the same instant into its date and its time", () => {
    expect(formatDate("2026-11-13T13:05:00.000Z")).toBe("13 nov 2026");
    expect(formatTime("2026-11-13T13:05:00.000Z")).toBe("13:05");
  });

  it("writes midnight as 00:00, not 24:00", () => {
    expect(formatTime("2026-11-13T00:00:00.000Z")).toBe("00:00");
  });
});

describe("short forms for dense rows", () => {
  const now = new Date("2026-11-14T10:00:00.000Z");

  it("drops the year when it is this year", () => {
    expect(formatDateShort("2026-11-13T13:05:00.000Z", now)).toBe("13 nov");
    expect(formatDateTimeShort("2026-11-13T13:05:00.000Z", now)).toBe("13 nov, 13:05");
  });

  it("keeps the year (and drops the time) for another year", () => {
    expect(formatDateShort("2025-12-31T12:00:00.000Z", now)).toBe("31 dez 2025");
    expect(formatDateTimeShort("2025-12-31T12:00:00.000Z", now)).toBe("31 dez 2025");
  });

  it("returns an em dash for no value", () => {
    expect(formatDateShort(null, now)).toBe("—");
    expect(formatDateTimeShort("nope", now)).toBe("—");
  });
});

describe("formatRelative", () => {
  const now = new Date("2026-11-14T12:00:00.000Z");
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

  it("reads 'agora mesmo' under a minute, either way", () => {
    expect(formatRelative(ago(30_000), now)).toBe("agora mesmo");
    expect(formatRelative(new Date(now.getTime() + 30_000), now)).toBe("agora mesmo");
  });

  it("goes minutes → hours → days, days from 48 h on", () => {
    expect(formatRelative(ago(5 * MINUTE), now)).toBe("há 5 min");
    expect(formatRelative(ago(3 * HOUR), now)).toBe("há 3 h");
    expect(formatRelative(ago(47 * HOUR), now)).toBe("há 47 h");
    expect(formatRelative(ago(48 * HOUR), now)).toBe("há 2 d");
    expect(formatRelative(ago(54 * DAY + 9 * HOUR), now)).toBe("há 54 d");
  });

  it("says 'daqui a' for the future", () => {
    expect(formatRelative(new Date(now.getTime() + 2 * HOUR), now)).toBe("daqui a 2 h");
  });

  it("returns an em dash for no value", () => {
    expect(formatRelative(null, now)).toBe("—");
  });
});

/* -------------------------------------------------------------------------- */
/* Durations and deadlines                                                    */
/* -------------------------------------------------------------------------- */

describe("formatSpan", () => {
  it("minutes under an hour, hours under 48 h, days from 48 h on, rounded down", () => {
    expect(formatSpan(10_000)).toBe("menos de 1 min");
    expect(formatSpan(20 * MINUTE)).toBe("20 min");
    expect(formatSpan(59 * MINUTE + 59_000)).toBe("59 min");
    expect(formatSpan(HOUR)).toBe("1 h");
    expect(formatSpan(47 * HOUR + 59 * MINUTE)).toBe("47 h");
    expect(formatSpan(48 * HOUR)).toBe("2 d");
    expect(formatSpan(3 * DAY + 23 * HOUR)).toBe("3 d");
  });

  it("treats negative input as its length and non-finite input as no value", () => {
    expect(formatSpan(-5 * HOUR)).toBe("5 h");
    expect(formatSpan(Number.NaN)).toBe("—");
  });
});

describe("formatHours", () => {
  it("formats a value in hours with the same rule", () => {
    expect(formatHours(5)).toBe("5 h");
    expect(formatHours(72)).toBe("3 d");
    expect(formatHours(null)).toBe("—");
  });
});

describe("formatDeadline", () => {
  const now = new Date("2026-11-14T12:00:00.000Z");
  const at = (ms: number) => new Date(now.getTime() + ms).toISOString();

  it("returns null when there is no deadline, so nothing is rendered", () => {
    expect(formatDeadline(null, now)).toBeNull();
    expect(formatDeadline(undefined, now)).toBeNull();
    expect(formatDeadline("", now)).toBeNull();
    expect(formatDeadline("garbage", now)).toBeNull();
  });

  it("reads an overdue task in days from 48 h on (1305 h is 54 d)", () => {
    const phrase = formatDeadline(at(-1305 * HOUR), now);
    expect(phrase).toMatchObject({ label: "atrasada 54 d", span: "54 d", overdue: true });
  });

  it("reads a recent overdue in hours and minutes, at least one minute", () => {
    expect(formatDeadline(at(-5 * HOUR), now)?.label).toBe("atrasada 5 h");
    expect(formatDeadline(at(-20 * MINUTE), now)?.label).toBe("atrasada 20 min");
    expect(formatDeadline(at(-1000), now)?.label).toBe("atrasada 1 min");
  });

  it("phrases the time left, singular for one unit", () => {
    expect(formatDeadline(at(3 * DAY + 4 * HOUR), now)?.label).toBe("faltam 3 d");
    expect(formatDeadline(at(30 * HOUR), now)?.label).toBe("faltam 30 h");
    expect(formatDeadline(at(HOUR + 10 * MINUTE), now)?.label).toBe("falta 1 h");
    expect(formatDeadline(at(30 * MINUTE), now)?.label).toBe("faltam 30 min");
    expect(formatDeadline(at(20_000), now)?.label).toBe("falta menos de 1 min");
  });

  it("is not overdue at the exact deadline", () => {
    expect(formatDeadline(at(0), now)?.overdue).toBe(false);
  });

  it("takes the masculine form for a prazo or a project", () => {
    expect(formatDeadline(at(-3 * DAY), now, { gender: "m" })?.label).toBe("atrasado 3 d");
  });

  it("exposes the signed remaining time", () => {
    expect(formatDeadline(at(-HOUR), now)?.remainingMs).toBe(-HOUR);
  });
});

/* -------------------------------------------------------------------------- */
/* Money and numbers                                                          */
/* -------------------------------------------------------------------------- */

describe("formatMoney", () => {
  // pt-PT puts a (narrow) no-break space before the symbol and between thousands.
  const plain = (text: string) => text.replace(/[  ]/g, " ");

  it("always writes two decimals", () => {
    expect(plain(formatMoney(0))).toBe("0,00 €");
    expect(plain(formatMoney(12.5))).toBe("12,50 €");
    expect(plain(formatMoney(3))).toBe("3,00 €");
    expect(plain(formatMoney(12345.5))).toBe("12 345,50 €");
  });

  it("never prints four decimals; a sub-cent spend reads '< 0,01 €'", () => {
    expect(plain(formatMoney(0.0023))).toBe("< 0,01 €");
    expect(plain(formatMoney(0.007))).toBe("0,01 €");
  });

  it("does not print minus zero", () => {
    expect(plain(formatMoney(-0))).toBe("0,00 €");
  });

  it("writes dollars too", () => {
    expect(plain(formatMoney(1.5, "USD"))).toBe("1,50 US$");
  });

  it("returns an em dash for no value", () => {
    expect(formatMoney(null)).toBe("—");
    expect(formatMoney(Number.NaN)).toBe("—");
  });
});

describe("formatNumber", () => {
  const plain = (text: string) => text.replace(/[  ]/g, " ");

  it("groups thousands the pt-PT way", () => {
    expect(formatNumber(1234)).toBe("1234");
    expect(plain(formatNumber(12345))).toBe("12 345");
    expect(formatNumber(1.5, 1)).toBe("1,5");
    expect(formatNumber(undefined)).toBe("—");
  });
});

/* -------------------------------------------------------------------------- */
/* Enum labels                                                                */
/* -------------------------------------------------------------------------- */

const enums = Constants.public.Enums;

/** A label must exist, be sentence case and never be the raw value or pre-AO90 spelling. */
function expectCovered(values: readonly string[], table: Readonly<Record<string, string>>) {
  for (const value of values) {
    const label = table[value];
    expect(label, `missing label for "${value}"`).toBeTruthy();
    expect(label).not.toBe(value);
    expect(label!.charAt(0)).toBe(label!.charAt(0).toLocaleUpperCase("pt-PT"));
    expect(label).not.toMatch(/activ|inactiv/i);
  }
}

describe("enum labels", () => {
  it("covers every value of every enum the UI prints", () => {
    expectCovered(enums.task_status, TASK_STATUS_LABEL);
    expectCovered(enums.assignee_type, ASSIGNEE_TYPE_LABEL);
    expectCovered([...enums.agent_kind, "unassigned"], AGENT_KIND_LABEL);
    expectCovered(enums.task_origin, TASK_ORIGIN_LABEL);
    expectCovered(enums.mandate_status, MANDATE_STATUS_LABEL);
    expectCovered(enums.mandate_role, MANDATE_ROLE_LABEL);
    expectCovered(enums.mandate_capability, MANDATE_CAPABILITY_LABEL);
    expectCovered(enums.project_phase, PROJECT_PHASE_LABEL);
    expectCovered(enums.sentinel_action, SENTINEL_ACTION_LABEL);
    expectCovered(enums.usage_outcome, USAGE_OUTCOME_LABEL);
    expectCovered(apiScopeValues, API_SCOPE_LABEL);
    expectCovered(["active", "paused", "archived"], PROJECT_STATUS_LABEL);
  });

  it("writes the words most often left in English in pt-PT (AO90)", () => {
    expect(TASK_STATUS_LABEL.done).toBe("Concluída");
    expect(ASSIGNEE_TYPE_LABEL.unassigned).toBe("Sem atribuição");
    expect(ASSIGNEE_TYPE_LABEL.admin).toBe("Alex");
    expect(AGENT_KIND_LABEL.human).toBe("Pessoa");
    expect(PROJECT_STATUS_LABEL.active).toBe("Ativo");
    expect(PROJECT_STATUS_LABEL.paused).toBe("Inativo");
    expect(API_SCOPE_LABEL["agent:read"]).toBe("Leitura do agente");
  });

  it("sentence-cases the phase table it re-uses", () => {
    expect(PROJECT_PHASE_LABEL.build).toBe("Construção");
  });

  it("humanises a value no table knows instead of printing it raw", () => {
    expect(humanizeEnum("in_progress")).toBe("In progress");
    expect(humanizeEnum("agent:read")).toBe("Agent read");
    expect(humanizeEnum("__")).toBe("—");
  });
});

describe("apiKeyState", () => {
  it("revoked wins over suspended", () => {
    expect(apiKeyState({ revoked_at: "x", suspended_at: "y" })).toBe("revoked");
    expect(apiKeyState({ revoked_at: null, suspended_at: "y" })).toBe("suspended");
    expect(apiKeyState({ revoked_at: null, suspended_at: null })).toBe("active");
    expect(apiKeyState({ revoked_at: null })).toBe("active");
  });
});

describe("actorLabel", () => {
  it("names Alex, the system, Atlas, agents, Hermes profiles and guests", () => {
    expect(actorLabel("admin")).toBe("Alex");
    expect(actorLabel("owner")).toBe("Alex");
    expect(actorLabel("system")).toBe("Sistema");
    expect(actorLabel("seed")).toBe("Sistema");
    expect(actorLabel(null)).toBe("Sistema");
    expect(actorLabel("atlas")).toBe("Atlas");
    // A share-link event is `guest:<link id>` (`shareActor`): never a name the guest typed, and
    // whatever follows the prefix never maps to the owner, Sistema or Atlas.
    expect(actorLabel("guest:4f2a9c11-aaaa")).toBe("Convidado");
    expect(actorLabel("guest:admin")).toBe("Convidado");
    expect(actorLabel("guest:atlas")).toBe("Convidado");
    // An agent keeps its kind: `agent:owner` must never read like the owner.
    expect(actorLabel("agent:reviewer-sonnet")).toBe("Agente reviewer-sonnet");
    expect(actorLabel("agent:owner")).toBe("Agente owner");
    expect(actorLabel("agent:Alex")).toBe("Agente Alex");
    expect(actorLabel("agent:atlas")).toBe("Agente atlas");
    expect(actorLabel("agent:")).toBe("Agente");
    expect(actorLabel("hermes:dev")).toBe("Hermes dev");
    expect(actorLabel("guest:4f2a")).toBe("Convidado");
  });

  it("returns any other actor (a key's name) as written", () => {
    expect(actorLabel("  n8n  ")).toBe("n8n");
  });
});

describe("eventLabel", () => {
  it("uses the feed's verb and names an unknown type as an event, never in English", () => {
    expect(eventLabel("status")).toBe("mudou o estado");
    expect(eventLabel("guest.note")).toBe("comentou (convidado)");
    // It used to read "phase changed", English presented as a pt-PT verb.
    // An unknown type keeps the sentence pt-PT; the id is shown apart, in mono.
    expect(eventLabel("phase_changed")).toBe("registou um evento");
    expect(eventLabel("weird custom type")).toBe("registou um evento");
    expect(isKnownEventType("status")).toBe(true);
    expect(isKnownEventType("weird.custom_type")).toBe(false);
    expect(eventLabel("  ")).toBe("registou um evento");
  });
});

/* -------------------------------------------------------------------------- */
/* Status → label + tone                                                      */
/* -------------------------------------------------------------------------- */

describe("statusMeta", () => {
  it("has a label and a brand tone for every value of every kind", () => {
    const tones = new Set(["teal", "orange", "terracotta", "muted"]);
    for (const [kind, table] of Object.entries(STATUS_META)) {
      for (const [value, meta] of Object.entries(table)) {
        expect(meta.label, `${kind}.${value}`).toBeTruthy();
        expect(meta.label).not.toBe(value);
        expect(tones.has(meta.tone)).toBe(true);
      }
    }
  });

  it("covers every task status and approval decision in the database", () => {
    for (const status of enums.task_status) expect(STATUS_META.task[status]).toBeDefined();
    for (const decision of enums.approval_decision) {
      expect(STATUS_META.approval[decision]).toBeDefined();
    }
    for (const status of enums.mandate_status) expect(STATUS_META.mandate[status]).toBeDefined();
  });

  it("maps the meanings to the brand: blocked is urgency, review waits on Alex, done flows", () => {
    expect(statusMeta("task", "blocked").tone).toBe("terracotta");
    expect(statusMeta("task", "review").tone).toBe("orange");
    expect(statusMeta("task", "done")).toEqual({ label: "Concluída", tone: "teal" });
    expect(statusMeta("approval", "pending")).toEqual({ label: "Pendente", tone: "orange" });
    expect(statusMeta("key", "revoked")).toEqual({ label: "Revogada", tone: "muted" });
    expect(statusMeta("agent", "working").tone).toBe("orange");
    expect(statusMeta("service", "stale").tone).toBe("terracotta");
  });

  it("strikes cancelled work through", () => {
    expect(statusMeta("task", "cancelled").struck).toBe(true);
    expect(statusMeta("task", "todo").struck).toBeUndefined();
  });

  it("humanises an unknown value as muted instead of crashing", () => {
    expect(statusMeta("task", "on_hold" as never)).toEqual({ label: "On hold", tone: "muted" });
  });

  it("statusLabel is the word alone", () => {
    expect(statusLabel("mandate", "active")).toBe("Ativo");
  });
});

/* -------------------------------------------------------------------------- */
/* The English default and other time zones                                   */
/* -------------------------------------------------------------------------- */

describe("in another language and time zone", () => {
  const root = document.documentElement;
  const before = { lang: root.getAttribute("lang"), tz: root.getAttribute("data-tz") };

  const setInstance = (lang: string, tz: string) => {
    root.setAttribute("lang", lang);
    root.setAttribute("data-tz", tz);
  };

  afterEach(() => {
    setInstance(before.lang ?? "pt-PT", before.tz ?? "Europe/Lisbon");
    vi.resetModules();
  });

  it("writes English dates day first, with a capital month and a 24-hour clock", () => {
    setInstance("en", "UTC");
    const now = new Date("2026-11-14T10:00:00.000Z");
    expect(formatDateTime("2026-11-13T13:05:00.000Z")).toBe("13 Nov 2026, 13:05");
    expect(formatDate("2026-02-03T09:00:00.000Z")).toBe("3 Feb 2026");
    expect(formatDateTimeShort("2026-11-13T13:05:00.000Z", now)).toBe("13 Nov, 13:05");
    expect(formatDateShort("2025-12-31T12:00:00.000Z", now)).toBe("31 Dec 2025");
    expect(formatDay("2026-05-01")).toBe("1 May 2026");
  });

  it("uses the instance's zone, summer time included", () => {
    setInstance("en", "America/New_York");
    expect(formatDateTime("2026-01-15T03:00:00.000Z")).toBe("14 Jan 2026, 22:00");
    expect(formatDateTime("2026-07-15T03:00:00.000Z")).toBe("14 Jul 2026, 23:00");
    setInstance("en", "Asia/Kolkata");
    expect(formatDateTime("2026-01-15T20:00:00.000Z")).toBe("16 Jan 2026, 01:30");
    expect(dayKey("2026-01-15T20:00:00.000Z")).toBe("2026-01-16");
    expect(dayKey("nope")).toBeNull();
  });

  it("phrases relative times and deadlines in English word order", () => {
    setInstance("en", "UTC");
    const now = new Date("2026-11-14T12:00:00.000Z");
    const at = (ms: number) => new Date(now.getTime() + ms);
    expect(formatRelative(at(-20_000), now)).toBe("just now");
    expect(formatRelative(at(-3 * HOUR), now)).toBe("3 h ago");
    expect(formatRelative(at(2 * HOUR), now)).toBe("in 2 h");
    expect(formatDeadline(at(3 * DAY + HOUR), now)?.label).toBe("3 d left");
    expect(formatDeadline(at(20_000), now)?.label).toBe("less than 1 min left");
    expect(formatDeadline(at(-54 * DAY), now)?.label).toBe("54 d overdue");
    expect(formatDeadline(at(-54 * DAY), now, { gender: "m" })?.label).toBe("54 d overdue");
  });

  it("writes money and numbers the English way", () => {
    setInstance("en", "UTC");
    expect(formatMoney(12345.5)).toBe("€12,345.50");
    expect(formatMoney(0.001)).toBe("< €0.01");
    expect(formatMoney(1.5, "USD")).toBe("$1.50");
    expect(formatNumber(12345)).toBe("12,345");
  });

  it("has an English word for every label, and knows a verb that equals its type", async () => {
    setInstance("en", "UTC");
    vi.resetModules();
    const english = await import("./index");
    const words = Object.entries(english)
      .filter(([name]) => name.endsWith("_LABEL"))
      .flatMap(([, table]) => Object.values(table as Record<string, string>));
    expect(words.length).toBeGreaterThan(80);
    expect(words.filter((word) => /[^\x20-\x7e]/.test(word))).toEqual([]);
    expect(english.TASK_STATUS_LABEL.done).toBe("Done");
    expect(english.PROJECT_PHASE_LABEL.paused).toBe("Paused");
    expect(english.eventLabel("deleted")).toBe("deleted");
    expect(english.isKnownEventType("deleted")).toBe(true);
    expect(english.eventLabel("mystery")).toBe("recorded an event");
    expect(english.actorLabel("agent:reviewer")).toBe("Agent reviewer");
  });
});
