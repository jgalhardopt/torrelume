/**
 * The Sentinela area on an English instance: the suite runs in Portuguese, so the settings are changed
 * before the modules load (their labels are module constants). It covers what a translation can break:
 * the word that arms the kill switch, how numbers are typed, and Portuguese left in the alerts, the
 * briefing and the rules.
 */
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterAll, describe, expect, it, vi } from "vitest";

const root = document.documentElement;
const before = { lang: root.getAttribute("lang"), tz: root.getAttribute("data-tz") };
root.setAttribute("lang", "en");
root.setAttribute("data-tz", "America/New_York");
afterAll(() => {
  root.setAttribute("lang", before.lang ?? "");
  root.setAttribute("data-tz", before.tz ?? "");
});

vi.mock("./actions", () => ({ SENTINELA_ACTIONS: {} }));

const { KillSwitch } = await import("./KillSwitch");
const { overCapText, parseEurField, parseTokensField } = await import("./MandatesPanel");
const { STATUS_LABEL } = await import("./format");
const { formatAlert } = await import("@/lib/sentinel/alerts");
const { buildSentinelaSection, sentinelaTextPt } = await import("@/lib/sentinel/briefing");
const { DEFAULT_SENTINEL_CONFIG } = await import("@/lib/sentinel/config");
const { evaluate } = await import("@/lib/sentinel/rules");
const { NOW, mandate, snapshot } = await import("@/lib/sentinel/test-fixtures");

const PORTUGUESE =
  /[ãõçáéíóúâêô]|\b(de|do|da|agora|alertas?|mandatos?|chaves?|vezes|gasto|ausente|pausado|revogado)\b/i;

describe("the kill switch in English", () => {
  it("is armed by STOP, not by the Portuguese word", async () => {
    const user = userEvent.setup();
    const killSwitch = vi.fn(async () => ({
      ok: true as const,
      paused: 1,
      mandateIds: ["m"],
      eventId: 7,
      suspendedKeys: 2,
      gateway: null,
    }));
    render(
      <KillSwitch
        activeCount={1}
        pausedMacCount={0}
        globalKeys={{ live: 1, suspended: 0 }}
        actions={{ killSwitch, resumeMac: vi.fn(), resumeGlobalKeys: vi.fn() } as never}
      />,
    );
    await user.click(screen.getByTestId("kill-switch-open"));
    expect(screen.getByLabelText("Type STOP to confirm")).toBeInTheDocument();
    expect(screen.getByRole("dialog").textContent).not.toMatch(PORTUGUESE);

    const word = screen.getByTestId("kill-switch-confirm-input");
    await user.type(word, "parar{Enter}");
    expect(killSwitch).not.toHaveBeenCalled();
    await user.clear(word);
    await user.type(word, "stop{Enter}");
    expect(killSwitch).toHaveBeenCalledTimes(1);
    expect(await screen.findByTestId("kill-switch-result")).toHaveTextContent(
      "1 mandate paused, 2 global keys suspended",
    );
  });
});

describe("amounts in English", () => {
  it("reads a comma as thousands, never as €1", () => {
    expect(parseEurField("1,000")).toBe(1000);
    expect(parseEurField("12,500.25")).toBe(12_500.25);
    expect(parseEurField("2.5")).toBe(2.5);
    expect(parseEurField("2,5")).toBe(2.5);
    expect(parseTokensField("200,000")).toBe(200_000);
    expect(parseTokensField("200.5")).toBe("invalid");
  });

  it("writes them the English way", () => {
    expect(
      overCapText([
        { period: "day", spent: 1.05, cap: 1 },
        { period: "month", spent: 20, cap: 12 },
      ]),
    ).toMatch(
      /^Spent today \(UTC\) €1\.0500 of €1\.00; spent this month \(UTC\) €20\.0000 of €12\.00:/,
    );
  });
});

describe("no Portuguese left", () => {
  it("in the alert, the briefing and the labels", () => {
    const event = (id: number) => ({
      id,
      createdAt: NOW.toISOString(),
      rule: "kill_switch",
      severity: "critical" as const,
      mandateId: null,
      actionTaken: "kill_switch",
      summary: null,
    });
    const alert = formatAlert(
      [event(1), event(2)],
      { now: NOW, sentToday: 5, siteUrl: null },
      DEFAULT_SENTINEL_CONFIG,
      "last",
    );
    expect(alert.subject).toBe("[Torrelume Sentinel] 2 alerts");
    expect(alert.text).toMatch(/^\[CRITICAL\] Torrelume Sentinel: 2 alerts\n/);

    const briefing = sentinelaTextPt(
      buildSentinelaSection(
        {
          spend: { yesterday: { total_eur: 1 }, month: { total_eur: 2 } },
          heartbeats: [
            {
              service: "sentinel",
              beat_at: NOW.toISOString(),
              detail: { ok: true, caps: { mode: "soft", month_total_eur: 50 } },
            },
          ],
          refused: { audit_by_reason: [{ reason: "zz", count: 2 }] },
          events: { open_alert: 2, open_critical: 1 },
        },
        NOW,
      ),
    );
    expect(briefing).toBe(
      "Sentinel: API yesterday €1.00, this month €2.00 of €50.00 (soft limit); 2 ordinary errors; 3 open events (1 critical, 2 alerts).",
    );
    for (const text of [alert.text, briefing, ...Object.values(STATUS_LABEL)]) {
      expect(text).not.toMatch(PORTUGUESE);
    }
  });

  it("in what the rules write", () => {
    const m = mandate({ id: "b0000000-0000-4000-8000-000000000001", role: null });
    const { findings, errors } = evaluate(
      snapshot({
        mandates: [m],
        totalMonthEur: 30,
        firstApiUseAt: "2026-01-01T00:00:00Z",
        spend: [{ mandateId: m.id, dayEur: 900, monthEur: 900 }],
        mailRefusals: [{ keyPrefix: "gsk_ab", agentId: null, count: 3, lastAt: NOW.toISOString() }],
      }),
      { ...DEFAULT_SENTINEL_CONFIG, caps: { ...DEFAULT_SENTINEL_CONFIG.caps, monthTotalEur: 20 } },
    );
    expect(errors).toEqual([]);
    expect(findings.map((finding) => finding.rule)).toEqual(
      expect.arrayContaining([
        "spend.mandate.day_100",
        "spend.cap.total.month_100",
        "mail.non_atlas_key",
      ]),
    );
    for (const finding of findings) {
      expect(finding.summary).not.toMatch(PORTUGUESE);
      expect(finding.pause?.reason ?? "").not.toMatch(PORTUGUESE);
    }
  });
});
