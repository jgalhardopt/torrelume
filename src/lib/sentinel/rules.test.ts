/**
 * @vitest-environment node
 *
 * Every sentinel rule fires on the data that should fire it and stays quiet on the
 * data that should not, including the subscription-window rule pausing a
 * `ci_claude` mandate and never touching `mac_sessions`.
 */
import { describe, expect, it } from "vitest";

import { DEFAULT_SENTINEL_CONFIG, parseSentinelConfig, type SentinelConfig } from "./config";
import {
  capRule,
  capsAreSoft,
  evaluate,
  expiringMandates,
  formatEur,
  gatewayDriftRule,
  hardeningRule,
  livenessRule,
  outOfMandateRule,
  spendRule,
  subscriptionRule,
  taskFloodRule,
  taskLoopRule,
  tokensRule,
  unpricedRule,
  windowResetRule,
} from "./rules";
import {
  AGENT_A,
  BUILDER,
  CI,
  HARDENED,
  MAC,
  M_BUILDER,
  M_CI,
  M_MAC,
  M_REVIEWER,
  NOW,
  REVIEWER,
  daysAgo,
  mandate,
  minutesAgo,
  snapshot,
} from "./test-fixtures";

const C = DEFAULT_SENTINEL_CONFIG;
const withCaps = (caps: Partial<SentinelConfig["caps"]>): SentinelConfig =>
  parseSentinelConfig({ caps });

describe("spend per mandate (50 % digest, 80 % alert, 100 % pause)", () => {
  it("stays quiet below 50 %", () => {
    const s = snapshot({ spend: [{ mandateId: M_BUILDER, dayEur: 2.4, monthEur: 10 }] });
    expect(spendRule(s, C)).toEqual([]);
  });

  it("puts 50 % of the day budget in the digest", () => {
    const [f] = spendRule(
      snapshot({ spend: [{ mandateId: M_BUILDER, dayEur: 2.5, monthEur: 10 }] }),
      C,
    );
    expect(f).toMatchObject({ rule: "spend.mandate.day_50", severity: "digest", pause: null });
    expect(f?.dedupe).toBe(`spend.mandate.day_50:${M_BUILDER}:2026-11-12`);
  });

  it("records 80 % of the month budget as an alert", () => {
    const [f] = spendRule(
      snapshot({ spend: [{ mandateId: M_BUILDER, dayEur: 1, monthEur: 41 }] }),
      C,
    );
    expect(f).toMatchObject({ rule: "spend.mandate.month_80", severity: "alert", pause: null });
    expect(f?.dedupe).toBe(`spend.mandate.month_80:${M_BUILDER}:2026-11`);
  });

  it("pauses the mandate at 100 % of its day budget (a hard budget stop: critical)", () => {
    const [f] = spendRule(
      snapshot({ spend: [{ mandateId: M_BUILDER, dayEur: 5.02, monthEur: 12 }] }),
      C,
    );
    expect(f).toMatchObject({ rule: "spend.mandate.day_100", severity: "critical" });
    expect(f?.pause).toEqual({
      mandateIds: [M_BUILDER],
      reason: expect.stringContaining("spend.mandate.day_100"),
      action: "paused_mandate",
    });
    expect(f?.summary).toContain("pausado");
  });

  it("ignores paused mandates and mandates without a budget at that grain", () => {
    const s = snapshot({
      mandates: [
        mandate({ id: M_BUILDER, status: "paused", pausedReason: "Alex" }),
        mandate({ id: M_REVIEWER, eurPerDay: null, eurPerMonth: 100 }),
      ],
      spend: [
        { mandateId: M_BUILDER, dayEur: 99, monthEur: 99 },
        { mandateId: M_REVIEWER, dayEur: 20, monthEur: 20 },
      ],
    });
    expect(spendRule(s, C)).toEqual([]);
  });
});

describe("overall caps (soft for 14 days after the first €)", () => {
  const caps = withCaps({ monthTotalEur: 100, monthByProviderEur: { deepseek: 40 } });

  it("does nothing without caps or below 50 %", () => {
    expect(capRule(snapshot({ totalMonthEur: 1000 }), C)).toEqual([]);
    expect(capRule(snapshot({ totalMonthEur: 20 }), caps)).toEqual([]);
  });

  it("is soft before anything was spent and for 14 days after the first €", () => {
    expect(capsAreSoft(snapshot({ firstApiUseAt: null }), caps)).toBe(true);
    expect(capsAreSoft(snapshot({ firstApiUseAt: daysAgo(13.9) }), caps)).toBe(true);
    expect(capsAreSoft(snapshot({ firstApiUseAt: daysAgo(14.1) }), caps)).toBe(false);
  });

  it("only warns at 100 % while soft: no pause, severity alert", () => {
    const [f] = capRule(snapshot({ totalMonthEur: 120, firstApiUseAt: daysAgo(3) }), caps);
    expect(f).toMatchObject({ rule: "spend.cap.total.month_100", severity: "alert", pause: null });
    expect(f?.detail).toMatchObject({ mode: "soft" });
  });

  it("pauses every active automated API mandate at 100 % once hard (critical)", () => {
    const [f] = capRule(snapshot({ totalMonthEur: 120, firstApiUseAt: daysAgo(20) }), caps);
    expect(f).toMatchObject({ rule: "spend.cap.total.month_100", severity: "critical" });
    expect(f?.pause?.action).toBe("paused_all");
    expect([...(f?.pause?.mandateIds ?? [])].sort()).toEqual([M_BUILDER, M_REVIEWER]);
    expect(f?.pause?.mandateIds).not.toContain(M_CI);
    expect(f?.pause?.mandateIds).not.toContain(M_MAC);
  });

  it("a provider cap pauses only the mandates that spent on that provider", () => {
    const [f] = capRule(
      snapshot({
        firstApiUseAt: daysAgo(30),
        providerSpend: [{ provider: "deepseek", monthEur: 41, mandateIds: [M_REVIEWER] }],
        totalMonthEur: 41,
      }),
      caps,
    );
    expect(f).toMatchObject({ rule: "spend.cap.provider.month_100", severity: "critical" });
    expect(f?.pause?.mandateIds).toEqual([M_REVIEWER]);
  });

  it("soft and hard are separate findings (a hard stop after day 14 is not deduped away)", () => {
    const soft = capRule(snapshot({ totalMonthEur: 120, firstApiUseAt: daysAgo(3) }), caps)[0];
    const hard = capRule(snapshot({ totalMonthEur: 120, firstApiUseAt: daysAgo(20) }), caps)[0];
    expect(soft?.dedupe).not.toBe(hard?.dedupe);
  });
});

describe("subscription windows (automation yields to Alex)", () => {
  const high = {
    occurredAt: minutesAgo(1),
    fiveHourPct: 74,
    sevenDayPct: 40,
    resetsAt: null,
    sevenDayResetsAt: null,
  };

  it("pauses the ci_claude mandate when the 5-hour window passes 70 %", () => {
    const findings = subscriptionRule(snapshot({ subscription: high }), C);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ rule: "subscription.window_high", mandateId: M_CI });
    expect(findings[0]?.pause?.mandateIds).toEqual([M_CI]);
    expect(findings[0]?.pause?.reason).toMatch(/^subscription_window: 5h 74 % > 70 %/);
  });

  it("never touches the mac_sessions mandate", () => {
    const findings = subscriptionRule(
      snapshot({ subscription: { ...high, sevenDayPct: 99 }, mandates: [CI, MAC] }),
      C,
    );
    expect(findings.map((f) => f.mandateId)).toEqual([M_CI]);
    expect(findings.flatMap((f) => f.pause?.mandateIds ?? [])).not.toContain(M_MAC);
    expect(subscriptionRule(snapshot({ subscription: high, mandates: [MAC] }), C)).toEqual([]);
  });

  it("a config cannot make mac_sessions pausable", () => {
    const config = parseSentinelConfig({ subscription: { exemptRoles: [] } });
    expect(subscriptionRule(snapshot({ subscription: high, mandates: [MAC] }), config)).toEqual([]);
  });

  it("pauses on the 7-day window above 80 %", () => {
    const [f] = subscriptionRule(
      snapshot({ subscription: { ...high, fiveHourPct: 10, sevenDayPct: 81 } }),
      C,
    );
    expect(f?.pause?.reason).toContain("7d 81 % > 80 %");
  });

  it("stays quiet at or under the thresholds, and on a stale sample", () => {
    expect(
      subscriptionRule(
        snapshot({ subscription: { ...high, fiveHourPct: 70, sevenDayPct: 80 } }),
        C,
      ),
    ).toEqual([]);
    expect(
      subscriptionRule(snapshot({ subscription: { ...high, occurredAt: minutesAgo(400) } }), C),
    ).toEqual([]);
    expect(subscriptionRule(snapshot({ subscription: null }), C)).toEqual([]);
  });

  it("writes a window-reset event for a mandate it paused, and never resumes it", () => {
    const paused = mandate({
      ...CI,
      status: "paused",
      pausedReason: "subscription_window: 5h 74 % > 70 %",
      statusChangedAt: minutesAgo(90),
    });
    const sample = {
      occurredAt: minutesAgo(2),
      fiveHourPct: 30,
      sevenDayPct: 40,
      resetsAt: null,
      sevenDayResetsAt: null,
    };
    const [f] = windowResetRule(snapshot({ mandates: [paused, MAC], subscription: sample }), C);
    expect(f).toMatchObject({ rule: "subscription.window_reset", mandateId: M_CI, pause: null });
    // still high, or a pause for another reason, or a sample older than the pause: nothing
    expect(windowResetRule(snapshot({ mandates: [paused], subscription: high }), C)).toEqual([]);
    expect(
      windowResetRule(
        snapshot({ mandates: [{ ...paused, pausedReason: "kill_switch" }], subscription: sample }),
        C,
      ),
    ).toEqual([]);
    expect(
      windowResetRule(
        snapshot({ mandates: [paused], subscription: { ...sample, occurredAt: minutesAgo(120) } }),
        C,
      ),
    ).toEqual([]);
  });
});

describe("runaways", () => {
  it("task loop: the same task worked more than 5 times in an hour pauses the mandate", () => {
    const resource = "task:22222222-2222-4222-8222-222222222222";
    const [f] = taskLoopRule(
      snapshot({ taskWork: [{ mandateId: M_BUILDER, resource, count: 6 }] }),
      C,
    );
    expect(f).toMatchObject({ rule: "runaway.task_loop", severity: "alert" });
    expect(f?.pause?.mandateIds).toEqual([M_BUILDER]);
    expect(
      taskLoopRule(snapshot({ taskWork: [{ mandateId: M_BUILDER, resource, count: 5 }] }), C),
    ).toEqual([]);
  });

  it("tokens: above 5× the agent's own 7-day median pauses the mandates that used them", () => {
    const row = {
      agentId: AGENT_A,
      lastMinute: 60_000,
      median7d: 10_000,
      sampleMinutes: 200,
      mandateIds: [M_BUILDER],
    };
    const [f] = tokensRule(snapshot({ tokens: [row] }), C);
    expect(f).toMatchObject({ rule: "runaway.tokens", agentId: AGENT_A, mandateId: M_BUILDER });
    // one burst = one finding, whichever 10-minute bucket the tick falls in
    const peak = { ...row, peakMinute: "2026-11-12T11:28:00.000Z" };
    const a = tokensRule(snapshot({ tokens: [peak] }), C)[0];
    const b = tokensRule(
      snapshot({ tokens: [peak], now: new Date(NOW.getTime() + 9 * 60_000) }),
      C,
    )[0];
    expect(a?.dedupe).toBe(b?.dedupe);
    expect(f?.pause?.mandateIds).toEqual([M_BUILDER]);
    // exactly 5×, too little history, under the floor: quiet
    expect(tokensRule(snapshot({ tokens: [{ ...row, lastMinute: 50_000 }] }), C)).toEqual([]);
    expect(tokensRule(snapshot({ tokens: [{ ...row, sampleMinutes: 10 }] }), C)).toEqual([]);
    expect(
      tokensRule(snapshot({ tokens: [{ ...row, lastMinute: 1_500, median7d: 100 }] }), C),
    ).toEqual([]);
  });

  it("task flood: more than 20 tasks created in 10 minutes pauses the mandate", () => {
    const [f] = taskFloodRule(snapshot({ taskCreates: [{ mandateId: M_BUILDER, count: 21 }] }), C);
    expect(f).toMatchObject({ rule: "runaway.task_flood" });
    expect(f?.pause?.mandateIds).toEqual([M_BUILDER]);
    expect(
      taskFloodRule(snapshot({ taskCreates: [{ mandateId: M_BUILDER, count: 20 }] }), C),
    ).toEqual([]);
  });

  it("records a runaway on Alex's own sessions without pausing them", () => {
    const [f] = taskFloodRule(snapshot({ taskCreates: [{ mandateId: M_MAC, count: 40 }] }), C);
    expect(f?.mandateId).toBe(M_MAC);
    expect(f?.pause).toBeNull();
    expect(f?.summary).toContain("sem pausa");
  });
});

describe("out of mandate (3 refusals in 10 minutes)", () => {
  it("pauses and raises a critical alert at 3 (torrelume refusals + gateway refusals)", () => {
    const [f] = outOfMandateRule(
      snapshot({ refusals: [{ mandateId: M_REVIEWER, audit: 2, gateway: 1 }] }),
      C,
    );
    expect(f).toMatchObject({ rule: "mandate.out_of_scope", severity: "critical" });
    expect(f?.pause?.mandateIds).toEqual([M_REVIEWER]);
    expect(f?.summary).toContain("prompt injection");
  });

  it("stays quiet at 2, and for a mandate that is already paused", () => {
    expect(
      outOfMandateRule(
        snapshot({ refusals: [{ mandateId: M_REVIEWER, audit: 2, gateway: 0 }] }),
        C,
      ),
    ).toEqual([]);
    expect(
      outOfMandateRule(
        snapshot({
          mandates: [{ ...REVIEWER, status: "paused", pausedReason: "x" }],
          refusals: [{ mandateId: M_REVIEWER, audit: 9, gateway: 0 }],
        }),
        C,
      ),
    ).toEqual([]);
  });
});

describe("unpriced model (tokens > 0, €0 on the api meter)", () => {
  it("pauses the mandate and raises a critical alert", () => {
    const [f] = unpricedRule(
      snapshot({
        unpriced: [
          { mandateId: M_BUILDER, provider: "openrouter", model: "x/new", rows: 2, tokens: 900 },
        ],
      }),
      C,
    );
    expect(f).toMatchObject({ rule: "cost.unpriced_model", severity: "critical" });
    expect(f?.pause?.mandateIds).toEqual([M_BUILDER]);
  });

  it("stays quiet without tokens; still reports a call with no mandate (nothing to pause)", () => {
    expect(
      unpricedRule(
        snapshot({
          unpriced: [
            { mandateId: M_BUILDER, provider: "deepseek", model: "m", rows: 1, tokens: 0 },
          ],
        }),
        C,
      ),
    ).toEqual([]);
    const [f] = unpricedRule(
      snapshot({
        unpriced: [{ mandateId: null, provider: "deepseek", model: "m", rows: 1, tokens: 5 }],
      }),
      C,
    );
    expect(f?.pause).toBeNull();
  });
});

describe("liveness (15 minutes)", () => {
  it("is quiet with fresh heartbeats", () => {
    expect(livenessRule(snapshot(), C)).toEqual([]);
  });

  it("raises a critical alert when the ledger puller has been silent for 15 minutes", () => {
    const s = snapshot({
      heartbeats: [
        {
          service: "ledger_puller",
          beatAt: minutesAgo(16),
          detail: { gateway: "ok", gateway_ok_at: minutesAgo(16) },
        },
        {
          service: "reconciler",
          beatAt: minutesAgo(1),
          detail: { gateway: "ok", gateway_ok_at: minutesAgo(1) },
        },
      ],
    });
    const findings = livenessRule(s, C);
    expect(findings.map((f) => f.rule)).toEqual(["liveness.ledger_puller"]);
    expect(findings[0]?.severity).toBe("critical");
    expect(findings[0]?.dedupe).toBe("liveness.ledger_puller:2026-11-12T11");
  });

  it("reports a service that never beat, and the gateway when nobody reached it for 15 minutes", () => {
    const s = snapshot({
      heartbeats: [
        {
          service: "ledger_puller",
          beatAt: minutesAgo(1),
          detail: { gateway: "unreachable", gateway_ok_at: minutesAgo(20) },
        },
      ],
    });
    expect(
      livenessRule(s, C)
        .map((f) => f.rule)
        .sort(),
    ).toEqual(["liveness.gateway", "liveness.reconciler"]);
  });

  it("does not report the gateway while it is not configured", () => {
    const s = snapshot({
      heartbeats: [
        { service: "ledger_puller", beatAt: minutesAgo(1), detail: { gateway: "not_configured" } },
        { service: "reconciler", beatAt: minutesAgo(1), detail: { gateway: "not_configured" } },
      ],
    });
    expect(livenessRule(s, C)).toEqual([]);
  });
});

describe("liveness start-up grace", () => {
  const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);
  /** A fresh install: the puller beats, the reconciler has never beaten. */
  const fresh = snapshot({
    heartbeats: [
      {
        service: "ledger_puller",
        beatAt: minutesAgo(1),
        detail: { gateway: "ok", gateway_ok_at: minutesAgo(1) },
      },
    ],
  });

  it("raises nothing for a service never seen within 30 minutes of the sentinel's start", () => {
    expect(C.liveness.startupGraceMinutes).toBe(30);
    expect(livenessRule(fresh, C, { startedAt: ago(1) })).toEqual([]);
    expect(livenessRule(fresh, C, { startedAt: ago(29) })).toEqual([]);
    expect(evaluate(fresh, C, { startedAt: ago(1) }).findings).toEqual([]);
  });

  it("raises it once the grace is over (critical, as before)", () => {
    const findings = livenessRule(fresh, C, { startedAt: ago(30) });
    expect(findings.map((f) => [f.rule, f.severity])).toEqual([
      ["liveness.reconciler", "critical"],
    ]);
    expect(findings[0]?.summary).toBe("O reconciliador do gateway nunca deu sinal.");
    // without a known start (tests, other callers) there is no grace at all
    expect(livenessRule(fresh, C).map((f) => f.rule)).toEqual(["liveness.reconciler"]);
    // and a config can switch the grace off
    const none = parseSentinelConfig({ liveness: { startupGraceMinutes: 0 } });
    expect(livenessRule(fresh, none, { startedAt: ago(1) }).map((f) => f.rule)).toEqual([
      "liveness.reconciler",
    ]);
  });

  it("a service that beat once and went silent alerts at once, grace or not", () => {
    const silent = snapshot({
      heartbeats: [
        {
          service: "ledger_puller",
          beatAt: minutesAgo(1),
          detail: { gateway: "ok", gateway_ok_at: minutesAgo(1) },
        },
        {
          service: "reconciler",
          beatAt: minutesAgo(40),
          detail: { gateway: "ok", gateway_ok_at: minutesAgo(40) },
        },
      ],
    });
    const findings = livenessRule(silent, C, { startedAt: ago(1) });
    expect(findings.map((f) => f.rule)).toEqual(["liveness.reconciler"]);
    expect(findings[0]?.summary).toBe("Sem sinal do reconciliador do gateway há 40 min.");
  });

  it("the gateway: never answered is covered by the grace, answered once and silent is not", () => {
    const never = snapshot({
      heartbeats: [
        { service: "ledger_puller", beatAt: minutesAgo(1), detail: { gateway: "unreachable" } },
        { service: "reconciler", beatAt: minutesAgo(1), detail: { gateway: "unreachable" } },
      ],
    });
    expect(livenessRule(never, C, { startedAt: ago(2) })).toEqual([]);
    expect(livenessRule(never, C, { startedAt: ago(31) }).map((f) => f.rule)).toEqual([
      "liveness.gateway",
    ]);
    const gone = snapshot({
      heartbeats: [
        {
          service: "ledger_puller",
          beatAt: minutesAgo(1),
          detail: { gateway: "unreachable", gateway_ok_at: minutesAgo(20) },
        },
        { service: "reconciler", beatAt: minutesAgo(1), detail: { gateway: "unreachable" } },
      ],
    });
    expect(livenessRule(gone, C, { startedAt: ago(2) }).map((f) => f.rule)).toEqual([
      "liveness.gateway",
    ]);
  });

  it("the grace is configurable and validated", () => {
    expect(parseSentinelConfig({ liveness: { startupGraceMinutes: 45 } }).liveness).toMatchObject({
      startupGraceMinutes: 45,
      staleMinutes: 15,
    });
    expect(() => parseSentinelConfig({ liveness: { startupGraceMinutes: -1 } })).toThrow(
      /startupGraceMinutes/,
    );
    expect(() => parseSentinelConfig({ liveness: { startupGraceMinutes: 1.5 } })).toThrow();
  });
});

describe("budget windows are UTC days and months", () => {
  // 23:30 UTC on 15 July 2026 = 00:30 on the 16th in Lisbon (WEST, UTC+1).
  const SUMMER_NIGHT = new Date("2026-07-15T23:30:00.000Z");

  it("a mandate's day and month budgets are keyed on the UTC date, not Lisbon's", () => {
    const s = snapshot({
      now: SUMMER_NIGHT,
      spend: [{ mandateId: M_BUILDER, dayEur: 2.5, monthEur: 41 }],
    });
    expect(
      spendRule(s, C)
        .map((f) => f.dedupe)
        .sort(),
    ).toEqual([
      `spend.mandate.day_50:${M_BUILDER}:2026-07-15`,
      `spend.mandate.month_80:${M_BUILDER}:2026-07`,
    ]);
    // the last half hour of July in UTC is still July's budget (Lisbon is already in August)
    const endOfMonth = snapshot({
      now: new Date("2026-07-31T23:30:00.000Z"),
      spend: [{ mandateId: M_BUILDER, dayEur: 0, monthEur: 41 }],
    });
    expect(spendRule(endOfMonth, C)[0]?.dedupe).toBe(`spend.mandate.month_80:${M_BUILDER}:2026-07`);
  });

  it("the monthly caps too", () => {
    const s = snapshot({
      now: new Date("2026-07-31T23:30:00.000Z"),
      totalMonthEur: 60,
      firstApiUseAt: "2026-06-01T09:00:00.000Z",
    });
    expect(capRule(s, withCaps({ monthTotalEur: 100 }))[0]?.dedupe).toBe(
      "spend.cap.total.month_50:total:2026-07:hard",
    );
  });

  it("what is not a budget stays on Alex's day: the out-of-mandate daily count", () => {
    const s = snapshot({
      now: SUMMER_NIGHT,
      refusals: [{ mandateId: M_REVIEWER, audit: 1, gateway: 0, daily: 10 }],
    });
    expect(outOfMandateRule(s, C)[0]?.dedupe).toBe(
      `mandate.out_of_scope_daily:${M_REVIEWER}:2026-07-16`,
    );
  });
});

describe("sub-cent amounts keep 4 decimals (e2e issue 6)", () => {
  it("formats €0.0023 as 0,0023 €, zero and whole cents as before", () => {
    expect(formatEur(0.0023)).toMatch(/^0,0023\s€$/);
    expect(formatEur(0)).toMatch(/^0,00\s€$/);
    expect(formatEur(12.5)).toMatch(/^12,50\s€$/);
  });

  it("a €0.002 day budget reads as such in the summary, not 0,00 € de 0,00 €", () => {
    const s = snapshot({
      mandates: [mandate({ id: M_BUILDER, eurPerDay: 0.002, eurPerMonth: null })],
      spend: [{ mandateId: M_BUILDER, dayEur: 0.0023, monthEur: 0.0023 }],
    });
    const [f] = spendRule(s, C);
    expect(f?.rule).toBe("spend.mandate.day_100");
    expect(f?.summary).toMatch(/\(0,0023\s€ de 0,0020\s€\)/);
  });
});

describe("gateway drift (from the reconciler's heartbeat)", () => {
  it("turns an orphan key into a critical finding and a missing key into a digest", () => {
    const s = snapshot({
      heartbeats: [
        {
          service: "reconciler",
          beatAt: minutesAgo(1),
          detail: {
            gateway: "ok",
            gateway_ok_at: minutesAgo(1),
            drift: [
              { kind: "orphan_key", key_id: "vk-orphan-1" },
              { kind: "key_missing", mandate_id: M_BUILDER },
              { kind: "nonsense", key_id: "x" },
              { kind: "orphan_key", key_id: "bad id; drop table" },
            ],
          },
        },
      ],
    });
    const findings = gatewayDriftRule(s, C);
    expect(findings.map((f) => [f.rule, f.severity])).toEqual([
      ["gateway.orphan_key", "critical"],
      ["gateway.key_missing", "digest"],
      ["gateway.orphan_key", "critical"],
    ]);
    expect(findings[1]?.mandateId).toBe(M_BUILDER);
    expect(findings[2]?.detail).toMatchObject({ key_id: null });
  });

  it("ignores a stale reconciler report and an empty drift list", () => {
    expect(gatewayDriftRule(snapshot(), C)).toEqual([]);
    const stale = snapshot({
      heartbeats: [
        {
          service: "reconciler",
          beatAt: minutesAgo(30),
          detail: { drift: [{ kind: "orphan_key", key_id: "k" }] },
        },
      ],
    });
    expect(gatewayDriftRule(stale, C)).toEqual([]);
  });

  it("flags the news feed being switched on and dropped log rows", () => {
    const s = snapshot({
      heartbeats: [
        { service: "reconciler", beatAt: minutesAgo(1), detail: { news_feed: true } },
        { service: "ledger_puller", beatAt: minutesAgo(1), detail: { logs_dropped: 3 } },
      ],
    });
    expect(gatewayDriftRule(s, C).map((f) => f.rule)).toEqual([
      "gateway.news_feed_on",
      "gateway.logs_dropped",
    ]);
  });
});

describe("hardening: torrelume_guard.check_hardening() is the verdict", () => {
  const failing = (message: string) => ({ ok: false, message });

  it("is quiet on the hardened catalogue, or when the check did not run this tick", () => {
    expect(hardeningRule(snapshot({ hardening: HARDENED }), C)).toEqual([]);
    expect(hardeningRule(snapshot({ hardening: null }), C)).toEqual([]);
  });

  it("anon executing a public function outside the allowlist: check_hardening fails → critical", () => {
    // what the store reports after `grant execute on function public.agent_task_list(…) to anon`
    const message =
      "hardening: agent_task_list(text,uuid,…) to anon is executable outside the allowlist (default ACLs after a restore, or a missing REVOKE?)";
    const findings = hardeningRule(
      snapshot({ hardening: { ...HARDENED, guard: failing(message) } }),
      C,
    );
    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({
      rule: "hardening.check",
      severity: "critical",
      pause: null,
    });
    expect(findings[0]?.summary).toContain("outside the allowlist");
    expect(findings[0]?.detail).toEqual({ message });
  });

  it("a check that cannot run (no grant, no function) fails closed: critical", () => {
    const [f] = hardeningRule(
      snapshot({
        hardening: {
          ...HARDENED,
          guard: failing("permission denied for function check_hardening"),
        },
      }),
      C,
    );
    expect(f).toMatchObject({ rule: "hardening.check", severity: "critical" });
  });

  it("one finding per drift, carrying every open item the catalogue shows as detail", () => {
    const findings = hardeningRule(
      snapshot({
        hardening: {
          ...HARDENED,
          guard: failing("hardening: pg_net is reachable by torrelume_gateway"),
          netReachableBy: ["torrelume_gateway"],
          auditOwners: { ...HARDENED.auditOwners, "public.audit_log_id_seq": "postgres" },
          auditAcl: [...(HARDENED.auditAcl ?? []), "anon=UPDATE"],
          auditColumnWriters: ["service_role"],
          auditTriggers: { audit_log_append_only: "O", audit_log_guard_insert: "A" },
          eventTriggers: { ...HARDENED.eventTriggers, torrelume_protect_audit_log_drop: null },
        },
      }),
      C,
    );
    expect(findings.map((f) => f.rule)).toEqual(["hardening.check"]);
    expect(findings[0]?.detail).toMatchObject({
      message: "hardening: pg_net is reachable by torrelume_gateway",
      pg_net_roles: ["torrelume_gateway"],
      audit_owners: ["public.audit_log_id_seq=postgres"],
      audit_column_writers: ["service_role"],
      audit_triggers: { audit_log_append_only: "O" },
      event_triggers: { torrelume_protect_audit_log_drop: null },
    });
    expect(findings[0]?.summary).toContain("pg_net acessível a torrelume_gateway");
  });

  it("check_hardening ok: the catalogue details alone raise nothing (single source of truth)", () => {
    expect(
      hardeningRule(
        snapshot({ hardening: { ...HARDENED, netReachableBy: ["torrelume_gateway"] } }),
        C,
      ),
    ).toEqual([]);
  });

  it("the audit_log function bodies, which check_hardening does not verify, keep their own finding", () => {
    const findings = hardeningRule(
      snapshot({
        hardening: {
          ...HARDENED,
          auditFnSha256: {
            ...HARDENED.auditFnSha256,
            "public.audit_log_guard_insert()": "0".repeat(64),
          },
        },
      }),
      C,
    );
    expect(findings.map((f) => [f.rule, f.severity])).toEqual([
      ["hardening.audit_fn_hash", "critical"],
    ]);
  });

  it("a different message is a new event (dedupe by what was observed)", () => {
    const a = hardeningRule(snapshot({ hardening: { ...HARDENED, guard: failing("x") } }), C);
    const b = hardeningRule(snapshot({ hardening: { ...HARDENED, guard: failing("y") } }), C);
    expect(a[0]?.dedupe).not.toBe(b[0]?.dedupe);
  });

  it("an ACL check can be switched off in the config (detail only)", () => {
    const config = parseSentinelConfig({ hardening: { auditAcl: null } });
    const [f] = hardeningRule(
      snapshot({ hardening: { ...HARDENED, guard: failing("z"), auditAcl: ["x=SELECT"] } }),
      config,
    );
    expect(f?.detail).toEqual({ message: "z" });
  });
});

describe("repeated pauses, quiet starts and other edges", () => {
  it("hard stops ask for a repeated pause; warnings do not", () => {
    const [stop] = spendRule(
      snapshot({ spend: [{ mandateId: M_BUILDER, dayEur: 6, monthEur: 6 }] }),
      C,
    );
    expect(stop?.repeatPause).toBe(true);
    const [warn] = spendRule(
      snapshot({ spend: [{ mandateId: M_BUILDER, dayEur: 4.5, monthEur: 6 }] }),
      C,
    );
    expect(warn?.repeatPause).toBe(false);
    const caps = parseSentinelConfig({ caps: { monthTotalEur: 100 } });
    expect(
      capRule(snapshot({ totalMonthEur: 120, firstApiUseAt: daysAgo(20) }), caps)[0]?.repeatPause,
    ).toBe(true);
    expect(
      capRule(snapshot({ totalMonthEur: 120, firstApiUseAt: daysAgo(2) }), caps)[0]?.repeatPause,
    ).toBe(false);
  });

  it("tokens: an agent without history is caught above the absolute ceiling", () => {
    const row = {
      agentId: AGENT_A,
      lastMinute: 250_000,
      median7d: null,
      sampleMinutes: 3,
      mandateIds: [M_BUILDER],
    };
    const [f] = tokensRule(snapshot({ tokens: [row] }), C);
    expect(f).toMatchObject({ rule: "runaway.tokens" });
    expect(f?.detail).toMatchObject({ ceiling: 200_000 });
    expect(tokensRule(snapshot({ tokens: [{ ...row, lastMinute: 150_000 }] }), C)).toEqual([]);
  });

  it("out of mandate: 10 scope refusals in a day pause even below 3 in 10 minutes", () => {
    const [f] = outOfMandateRule(
      snapshot({ refusals: [{ mandateId: M_REVIEWER, audit: 1, gateway: 0, daily: 10 }] }),
      C,
    );
    expect(f).toMatchObject({ rule: "mandate.out_of_scope_daily", severity: "critical" });
    expect(f?.pause?.mandateIds).toEqual([M_REVIEWER]);
    expect(
      outOfMandateRule(
        snapshot({ refusals: [{ mandateId: M_REVIEWER, audit: 1, gateway: 0, daily: 9 }] }),
        C,
      ),
    ).toEqual([]);
  });

  it("liveness events are one per service per hour", () => {
    const stale = (now: Date) =>
      snapshot({
        now,
        heartbeats: [
          { service: "ledger_puller", beatAt: minutesAgo(40), detail: {} },
          { service: "reconciler", beatAt: minutesAgo(1), detail: { gateway: "not_configured" } },
        ],
      });
    const a = livenessRule(stale(NOW), C)[0];
    const b = livenessRule(stale(new Date(NOW.getTime() + 20 * 60_000)), C)[0];
    const c = livenessRule(stale(new Date(NOW.getTime() + 40 * 60_000)), C)[0];
    expect(a?.dedupe).toBe(b?.dedupe);
    expect(c?.dedupe).not.toBe(a?.dedupe);
  });

  it("a lagging ledger is a critical liveness finding", () => {
    const s = snapshot({
      heartbeats: [
        {
          service: "ledger_puller",
          beatAt: minutesAgo(1),
          detail: { gateway: "ok", gateway_ok_at: minutesAgo(1), lagging: true, lag_minutes: 14 },
        },
        {
          service: "reconciler",
          beatAt: minutesAgo(1),
          detail: { gateway: "ok", gateway_ok_at: minutesAgo(1) },
        },
      ],
    });
    expect(livenessRule(s, C).map((f) => [f.rule, f.severity])).toEqual([
      ["liveness.ledger_lag", "critical"],
    ]);
  });

  it("drift: unusable keys and a ledger gap are reported, unattributed spend too", () => {
    const s = snapshot({
      heartbeats: [
        {
          service: "reconciler",
          beatAt: minutesAgo(1),
          detail: {
            drift: [
              { kind: "key_bad_id", key_id: "bad?id" },
              { kind: "key_unparsed", count: 2 },
              { kind: "keys_truncated", count: 20000 },
              {
                kind: "ledger_gap",
                key_id: "vk-1",
                mandate_id: M_BUILDER,
                gateway_eur: 1.5,
                ledger_eur: 1.2,
              },
            ],
          },
        },
        {
          service: "ledger_puller",
          beatAt: minutesAgo(1),
          detail: { unattributed: 3, unattributed_eur: 0.42 },
        },
      ],
    });
    const findings = gatewayDriftRule(s, C);
    expect(findings.map((f) => [f.rule, f.severity])).toEqual([
      ["gateway.key_bad_id", "critical"],
      ["gateway.key_unparsed", "critical"],
      ["gateway.keys_truncated", "critical"],
      ["gateway.ledger_gap", "alert"],
      ["gateway.unattributed_spend", "alert"],
    ]);
    expect(findings[3]?.detail).toMatchObject({ gateway_eur: 1.5, ledger_eur: 1.2 });
  });
});

describe("expiry (digest)", () => {
  it("lists live mandates expiring within 7 days, soonest first", () => {
    const soon = mandate({ id: M_BUILDER, expiresAt: "2026-11-15T00:00:00.000Z" });
    const later = mandate({ id: M_REVIEWER, expiresAt: "2026-11-30T00:00:00.000Z" });
    const sooner = mandate({ id: M_CI, expiresAt: "2026-11-13T00:00:00.000Z", status: "paused" });
    expect(expiringMandates([soon, later, sooner], NOW, 7).map((m) => m.id)).toEqual([
      M_CI,
      M_BUILDER,
    ]);
    expect(expiringMandates([later], NOW, 7)).toEqual([]);
  });
});

describe("evaluate", () => {
  it("runs every rule, redacts summaries and keeps going past a broken rule", () => {
    const s = snapshot({
      spend: [{ mandateId: M_BUILDER, dayEur: 6, monthEur: 6 }],
      refusals: [{ mandateId: M_REVIEWER, audit: 3, gateway: 0 }],
    });
    const { findings, errors } = evaluate(s, C);
    expect(errors).toEqual([]);
    expect(findings.map((f) => f.rule).sort()).toEqual([
      "mandate.out_of_scope",
      "spend.mandate.day_100",
    ]);
    expect(new Set(findings.map((f) => f.dedupe)).size).toBe(findings.length);
  });

  it("a quiet snapshot produces nothing", () => {
    expect(evaluate(snapshot({ hardening: HARDENED }), C)).toEqual({ findings: [], errors: [] });
  });

  it("every rule id fits sentinel_events.rule", () => {
    const s = snapshot({
      spend: [{ mandateId: M_BUILDER, dayEur: 6, monthEur: 60 }],
      totalMonthEur: 500,
      firstApiUseAt: daysAgo(30),
      providerSpend: [{ provider: "openrouter", monthEur: 500, mandateIds: [M_BUILDER] }],
      hardening: {
        ...HARDENED,
        auditTriggers: { audit_log_append_only: "O", audit_log_guard_insert: "A" },
        netReachableBy: ["anon"],
      },
    });
    const config = withCaps({ monthTotalEur: 100, monthByProviderEur: { openrouter: 10 } });
    for (const f of evaluate(s, config).findings) {
      expect(f.rule).toMatch(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)*$/);
      expect(f.rule.length).toBeLessThanOrEqual(64);
    }
  });
});

describe("config", () => {
  it("rejects unknown fields and inverted thresholds", () => {
    expect(() => parseSentinelConfig({ spend: { digestPct: 90, alertPct: 80 } })).toThrow(
      /digestPct/,
    );
    expect(() => parseSentinelConfig({ spnd: {} })).toThrow(/sentinel config/);
    expect(() => parseSentinelConfig({ runaway: { taskWorkPerHour: 0 } })).toThrow();
  });

  it("merges a partial file over the ADR defaults", () => {
    const config = parseSentinelConfig({ caps: { monthTotalEur: 80 }, alerts: { maxPerDay: 3 } });
    expect(config.caps).toMatchObject({ monthTotalEur: 80, softDays: 14 });
    expect(config.alerts).toMatchObject({ maxPerDay: 3, maxAgeHours: 24 });
    expect(config.subscription).toMatchObject({ fiveHourPct: 70, sevenDayPct: 80 });
    expect(config.runaway.taskWorkPerHour).toBe(5);
    expect(parseSentinelConfig()).toEqual(DEFAULT_SENTINEL_CONFIG);
  });
});

describe("the fixtures stay quiet", () => {
  it("BUILDER is an active api mandate", () => {
    expect(BUILDER).toMatchObject({ status: "active", meter: "api" });
    expect(CI.role).toBe("ci_claude");
  });
});
