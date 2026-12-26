import { describe, expect, it } from "vitest";

import {
  isMeasuring,
  parseSentinelaOverview,
  projectSpendLabel,
  serviceState,
  spendTone,
  windowTone,
} from "./overview";

const NOW = new Date("2026-11-10T19:30:00.000Z");

describe("parseSentinelaOverview", () => {
  it("reads spend, caps from the sentinel's heartbeat, the window sample and every service", () => {
    const view = parseSentinelaOverview(
      {
        spend: {
          today_eur: "0.50000000",
          month_eur: 0.75,
          by_provider: [{ provider: "deepseek", today_eur: 0.5, month_eur: 0.75 }],
          by_agent: [
            { agent_id: "a", slug: "builder-1", name: "B", today_eur: 0.5, month_eur: 0.75 },
          ],
          by_project: [{ project_id: null, name: null, today_eur: 0, month_eur: 0.75 }],
          by_mandate: [{ mandate_id: "m1", today_eur: 0.5, month_eur: 0.75 }],
        },
        subscription: {
          occurred_at: "2026-11-10T19:27:00Z",
          five_hour_pct: 42,
          seven_day_pct: "61.00",
          resets_at: "2026-11-10T21:00:00Z",
          seven_day_resets_at: null,
          agent_slug: "alex-mac",
        },
        heartbeats: [
          {
            service: "sentinel",
            beat_at: "2026-11-10T19:29:00Z",
            ok: true,
            caps: {
              month_total_eur: 60,
              month_by_provider_eur: { deepseek: 40 },
              mode: "soft",
              soft_until: "2026-11-24T00:00:00Z",
            },
            subscription_limits: { five_hour_pct: 65, seven_day_pct: 75 },
          },
          {
            service: "reconciler",
            beat_at: "2026-11-10T19:00:00Z",
            ok: true,
            gateway: "not_configured",
          },
          { service: "ledger_puller", beat_at: "2026-11-10T19:29:30Z", ok: false },
        ],
      },
      NOW,
    );

    expect(view.spend).toMatchObject({
      todayEur: 0.5,
      monthEur: 0.75,
      byMandate: { m1: { todayEur: 0.5, monthEur: 0.75 } },
    });
    expect(view.spend.byProvider[0]).toMatchObject({ provider: "deepseek", monthCapEur: 40 });
    expect(view.caps).toEqual({
      monthTotalEur: 60,
      mode: "soft",
      softUntil: "2026-11-24T00:00:00Z",
    });
    expect(view.subscriptionLimits).toEqual({ fiveHourPct: 65, sevenDayPct: 75 });
    expect(view.subscription).toMatchObject({
      fiveHourPct: 42,
      sevenDayPct: 61,
      agentSlug: "alex-mac",
    });
    expect(view.heartbeats.map((h) => [h.service, h.ok])).toEqual([
      ["sentinel", true],
      ["ledger_puller", false], // the tick said not ok
      ["reconciler", false], // 30 minutes old
    ]);
    expect(view.heartbeats[2]?.gateway).toBe("not_configured");
  });

  it("never throws on junk: zeros, nulls, every service listed as silent, the default limits", () => {
    const view = parseSentinelaOverview("nonsense", NOW);
    expect(view.spend.todayEur).toBe(0);
    expect(view.subscription).toBeNull();
    expect(view.caps.mode).toBeNull();
    expect(view.subscriptionLimits).toEqual({ fiveHourPct: 70, sevenDayPct: 80 });
    expect(view.heartbeats.every((h) => !h.ok && h.beatAt === null)).toBe(true);
    expect(isMeasuring(view.caps)).toBe(true);
  });
});

describe("spend per project", () => {
  const view = parseSentinelaOverview(
    {
      spend: {
        by_project: [
          // the row's own project, or its mandate's only one (the database merged them)
          { project_id: "p1", name: "torrelume", today_eur: 0.1, month_eur: 2 },
          // a mandate with several projects, and one with none: their own rows
          {
            project_id: null,
            name: null,
            mandate_id: "11111111-2222-4333-8444-555555555555",
            mandate_slug: "builder-1",
            mandate_projects: 3,
            today_eur: 0.0023,
            month_eur: 1,
          },
          {
            project_id: null,
            name: null,
            mandate_id: "99999999-2222-4333-8444-555555555555",
            mandate_slug: null,
            mandate_projects: 0,
            today_eur: 0,
            month_eur: 0.5,
          },
          // no mandate at all
          { project_id: null, name: null, today_eur: 0, month_eur: 0.25 },
        ],
      },
    },
    NOW,
  );

  it("labels each row: the project, several projects or none of a mandate, no mandate", () => {
    expect(view.spend.byProject.map((p) => p.label)).toEqual([
      "torrelume",
      "vários projetos (mandato builder-1)",
      "nenhum projeto (mandato 99999999)",
      "sem projeto",
    ]);
    expect(view.spend.byProject[1]).toMatchObject({
      projectId: null,
      mandateId: "11111111-2222-4333-8444-555555555555",
      mandateProjects: 3,
      todayEur: 0.0023,
    });
  });

  it("never says 'sem projeto' for a row that has a mandate", () => {
    const base = { projectId: null, name: null, mandateSlug: null, mandateProjects: null };
    expect(projectSpendLabel({ ...base, mandateId: "abcdef12-0000" })).toBe(
      "nenhum projeto (mandato abcdef12)",
    );
    expect(projectSpendLabel({ ...base, mandateId: null })).toBe("sem projeto");
    expect(projectSpendLabel({ ...base, projectId: "p9", mandateId: null })).toBe(
      "projeto removido",
    );
  });
});

describe("tones", () => {
  it("spend: teal < 50 %, orange to 80 %, terracotta from 80 %, muted without a cap", () => {
    expect(spendTone(1, 10)).toBe("teal");
    expect(spendTone(5, 10)).toBe("orange");
    expect(spendTone(8, 10)).toBe("terracotta");
    expect(spendTone(12, 10)).toBe("terracotta");
    expect(spendTone(1, null)).toBe("muted");
  });

  it("windows: orange from 85 % of the limit, terracotta at it", () => {
    expect(windowTone(50, 70)).toBe("teal");
    expect(windowTone(60, 70)).toBe("orange");
    expect(windowTone(70, 70)).toBe("terracotta");
    expect(windowTone(null, 70)).toBe("muted");
  });

  it("the soft period shows until the sentinel says hard", () => {
    expect(isMeasuring({ monthTotalEur: 60, mode: "soft", softUntil: null })).toBe(true);
    expect(isMeasuring({ monthTotalEur: 60, mode: "hard", softUntil: null })).toBe(false);
  });
});

describe("serviceState", () => {
  const beat = (over: Record<string, unknown>) => ({
    service: "sentinel",
    beatAt: "2026-11-10T19:29:00Z",
    ageMinutes: 1,
    detailOk: true,
    ok: true,
    gateway: null,
    ...over,
  });
  const never = { beatAt: null, ageMinutes: null, detailOk: null, ok: false };
  const stale = { ageMinutes: 40, ok: false };

  it.each([
    ["fresh", beat({}), false, "ok"],
    ["a sentinel that never ran is optional", beat(never), true, "unset"],
    [
      "a reconciler that never ran, no gateway",
      beat({ ...never, service: "reconciler" }),
      false,
      "unset",
    ],
    [
      "a reconciler that never ran, with a gateway",
      beat({ ...never, service: "reconciler" }),
      true,
      "down",
    ],
    ["a sentinel that went silent", beat(stale), false, "down"],
    ["a sentinel whose last check failed", beat({ ok: false, detailOk: false }), false, "down"],
    [
      "a ledger reader that went silent",
      beat({ ...stale, service: "ledger_puller" }),
      false,
      "down",
    ],
    [
      "a scheduled call that stopped, with no gateway to reconcile",
      beat({ ...stale, service: "reconciler", gateway: "not_configured" }),
      false,
      "unset",
    ],
    [
      "the same once the app has a gateway",
      beat({ ...stale, service: "reconciler", gateway: "not_configured" }),
      true,
      "down",
    ],
  ])("%s", (_, heartbeat, gatewayConfigured, expected) => {
    expect(serviceState(heartbeat, gatewayConfigured)).toBe(expected);
  });
});
