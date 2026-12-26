/**
 * Reading a stored call for the page, and the Sentinela "Voz" numbers. The month and the
 * day are Lisbon's; the fixtures sit in summer (UTC+1), where a UTC implementation would put the
 * boundary rows in the wrong month or day.
 */
import { describe, expect, it } from "vitest";

import {
  durationText,
  endReasonLabel,
  parseLimits,
  parseTools,
  parseTranscript,
  summaryExcerpt,
  toolCount,
  voicePanelNumbers,
} from "./calls-view";
import type { CallUsageRow } from "./limits";

const MARKER = "[Atlas leu 2 emails — Clara: «Fatura» — texto não guardado]";
const LIMITS = { maxMinutes: 30, dayMinutes: 120, monthEur: 30 };

describe("stored call shapes", () => {
  it("keeps the turns in seq order, the mail marker exactly as stored, and drops a malformed turn", () => {
    const turns = parseTranscript([
      {
        seq: 2,
        role: "atlas",
        text: MARKER,
        at: "2026-12-12T10:00:05Z",
        handoff_id: "h",
        redacted: true,
      },
      { seq: 1, role: "user", text: "Lê o correio", at: "2026-12-12T10:00:01Z" },
      { seq: 3, role: "robot", text: "?", at: "x" },
      "nope",
    ]);
    expect(turns.map((t) => t.seq)).toEqual([1, 2]);
    expect(turns[1]?.text).toBe(MARKER);
    expect(turns[1]?.redacted).toBe(true);
    expect(parseTranscript(null)).toEqual([]);
  });

  it("counts the tools used without the read-back issue", () => {
    const tools = [
      { at: "2026-12-12T10:00:00Z", tool: "listar_tarefas", outcome: "result" },
      { at: "2026-12-12T10:00:10Z", tool: "criar_tarefa", outcome: "confirm", confirm_ref: 4 },
      { at: "2026-12-12T10:00:20Z", tool: "criar_tarefa", outcome: "result", confirm_ref: 4 },
      { at: "2026-12-12T10:00:30Z", tool: "ler_correio", outcome: "handoff", handoff_id: "h" },
      {
        at: "2026-12-12T10:00:40Z",
        tool: "decidir_aprovacao",
        outcome: "refused",
        code: "not_affirmed",
      },
      { tool: "broken" },
    ];
    expect(parseTools(tools)).toHaveLength(5);
    expect(toolCount(tools)).toBe(4);
    expect(toolCount("not an array")).toBe(0);
  });

  it("reads the limits it knows and ignores the rest", () => {
    expect(
      parseLimits({
        call_minutes: 30,
        day_minutes: "x",
        month_eur: 30,
        require_tap: false,
        other: 1,
      }),
    ).toEqual({ call_minutes: 30, month_eur: 30, require_tap: false });
    expect(parseLimits(null)).toEqual({});
  });

  it("writes lengths and end reasons in pt-PT", () => {
    expect(durationText(122)).toBe("2 min 2 s");
    expect(durationText(45)).toBe("45 s");
    expect(durationText(1800)).toBe("30 min");
    expect(durationText(null)).toBe("—");
    expect(endReasonLabel("hangup")).toBe("Desligada");
    expect(endReasonLabel("kill_switch")).toBe("Parar tudo");
    expect(endReasonLabel(null)).toBe("Em curso");
    expect(endReasonLabel("something_new")).toBe("something_new");
  });

  it("makes a plain one-line excerpt of the summary", () => {
    expect(
      summaryExcerpt("## Resumo\n\n- Criada a tarefa **Ligar à Clara**.\n- [link](https://x.pt)"),
    ).toBe("Resumo Criada a tarefa Ligar à Clara. link");
    expect(summaryExcerpt("a".repeat(300), 20)).toHaveLength(20);
    expect(summaryExcerpt(null)).toBeNull();
    expect(summaryExcerpt("   ")).toBeNull();
  });
});

describe("voicePanelNumbers (Lisbon month and day)", () => {
  // 1 Jul 2026, 11:00 in Lisbon (UTC+1).
  const NOW = new Date("2026-07-01T10:00:00Z");

  it("sums this Lisbon month's voice ledger rows and counts them", () => {
    const data = voicePanelNumbers({
      ledger: [
        // 1 Jul 00:30 Lisbon: this month (UTC would say June).
        { cost_eur: 0.5, occurred_at: "2026-06-30T23:30:00Z" },
        { cost_eur: "0.25", occurred_at: "2026-07-15T12:00:00Z" },
        // 1 Aug 00:30 Lisbon: next month (UTC would say July).
        { cost_eur: 9, occurred_at: "2026-07-31T23:30:00Z" },
        // 30 Jun 23:30 Lisbon: last month.
        { cost_eur: 7, occurred_at: "2026-06-30T22:30:00Z" },
      ],
      calls: [],
      limits: LIMITS,
      now: NOW,
      stopped: false,
    });
    expect(data.monthEur).toBe(0.75);
    expect(data.callsThisMonth).toBe(2);
    expect(data.monthFrom).toBe("2026-06-30T23:00:00.000Z");
    expect(data.monthTo).toBe("2026-07-31T23:00:00.000Z");
    expect(data.stopped).toBe(false);
  });

  it("counts today's minutes as the token route does: Lisbon day, open calls at their bound", () => {
    const calls: CallUsageRow[] = [
      // 1 Jul 00:30 Lisbon, ended after 5 min: today.
      {
        id: "a",
        started_at: "2026-06-30T23:30:00Z",
        ended_at: "2026-06-30T23:35:00Z",
        seconds: 300,
        max_seconds: 1800,
        cost_eur: 0.1,
      },
      // 30 Jun 23:30 Lisbon: yesterday, not counted in the day.
      {
        id: "b",
        started_at: "2026-06-30T22:30:00Z",
        ended_at: "2026-06-30T22:40:00Z",
        seconds: 600,
        max_seconds: 1800,
        cost_eur: 0.2,
      },
      // Open now: counts its 30-min bound.
      {
        id: "c",
        started_at: "2026-07-01T09:58:00Z",
        ended_at: null,
        seconds: null,
        max_seconds: 1800,
        cost_eur: null,
      },
    ];
    const data = voicePanelNumbers({ ledger: [], calls, limits: LIMITS, now: NOW, stopped: true });
    expect(data.daySeconds).toBe(300 + 1800);
    expect(data.openCall).toBe(true);
    expect(data.stopped).toBe(true);
  });

  it("keeps a failed read as null, never as zero", () => {
    const data = voicePanelNumbers({
      ledger: null,
      calls: null,
      limits: LIMITS,
      now: NOW,
      stopped: null,
    });
    expect(data.monthEur).toBeNull();
    expect(data.callsThisMonth).toBeNull();
    expect(data.daySeconds).toBeNull();
    expect(data.openCall).toBe(false);
    expect(data.stopped).toBeNull();
    expect(data.limits).toEqual(LIMITS);
  });
});
