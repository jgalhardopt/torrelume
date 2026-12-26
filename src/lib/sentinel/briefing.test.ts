/**
 * @vitest-environment node
 *
 * The "Sentinela" section of the 08:30 briefing, built from a `sentinel_briefing()`
 * result: spend yesterday and this month against the sentinel's caps (per provider, agent and
 * project), the latest subscription sample, refused attempts split scope / ordinary, mandates
 * expiring, open events, and the services' heartbeats.
 */
import { describe, expect, it } from "vitest";

import { buildBriefing } from "@/lib/agent-api/briefing";

import { buildSentinelaSection, sentinelaSectionSchema, sentinelaTextPt } from "./briefing";

const NOW = new Date("2026-11-12T08:30:00.000Z");
const M1 = "11111111-1111-4111-8111-111111111111";

const RPC = {
  now: NOW.toISOString(),
  spend: {
    yesterday: {
      total_eur: 1.2345,
      by_provider: [
        { provider: "deepseek", eur: 1.2 },
        { provider: "gemini", eur: 0.0345 },
      ],
      by_agent: [{ agent_id: "a1", slug: "hermes-builder", eur: 1.2345 }],
      by_project: [{ project_id: null, name: null, eur: 1.2345 }],
    },
    month: {
      total_eur: 12.4,
      by_provider: [
        { provider: "deepseek", eur: 12 },
        { provider: "gemini", eur: 0.4 },
      ],
      by_agent: [
        { agent_id: "a1", slug: "hermes-builder", eur: 11 },
        { agent_id: "a2", slug: "atlas", eur: 1.4 },
      ],
      by_project: [
        { project_id: "p1", name: "torrelume", eur: 2 },
        { project_id: null, name: null, eur: 10.4 },
      ],
    },
  },
  agent_month_budgets: [{ agent_id: "a1", slug: "hermes-builder", eur_per_month: 50 }],
  subscription: {
    occurred_at: "2026-11-12T08:20:00Z",
    five_hour_pct: 42,
    seven_day_pct: 17,
    resets_at: "2026-11-12T11:00:00Z",
    seven_day_resets_at: "2026-11-16T07:00:00Z",
    source: "claude_statusline",
  },
  refused: {
    audit_total: 9,
    audit_unknown_key: 1,
    audit_by_reason: [
      { reason: "project_not_in_mandate", count: 3 },
      { reason: "invalid_input", count: 5 },
      { reason: "mandate_paused", count: 6 },
      { reason: "unknown_key", count: 1 },
    ],
    audit: [
      { mandate_id: M1, slug: "hermes-builder", reason: "invalid_input", count: 5 },
      { mandate_id: M1, slug: "hermes-builder", reason: "project_not_in_mandate", count: 3 },
    ],
    gateway_total: 2,
    gateway_by_outcome: [
      { outcome: "refused_mandate", count: 1 },
      { outcome: "refused_budget", count: 1 },
    ],
    gateway: [{ mandate_id: M1, slug: "hermes-builder", outcome: "refused_mandate", count: 1 }],
  },
  expiring: [
    {
      mandate_id: M1,
      slug: "hermes-builder",
      role: "builder",
      status: "active",
      expires_at: "2026-11-15T09:00:00Z",
    },
  ],
  events: {
    open_digest: 2,
    open_alert: 1,
    open_critical: 1,
    unnotified_critical: 0,
    latest: [
      {
        id: 9,
        created_at: "2026-11-11T22:00:00Z",
        rule: "spend.mandate.day_80",
        severity: "alert",
        summary: "80 %",
        notified: false,
      },
    ],
  },
  heartbeats: [
    { service: "ledger_puller", beat_at: "2026-11-12T08:29:30Z", detail: { ok: true } },
    { service: "reconciler", beat_at: "2026-11-12T07:00:00Z", detail: { ok: true } },
    {
      service: "sentinel",
      beat_at: "2026-11-12T08:29:50Z",
      detail: {
        ok: true,
        caps: { month_total_eur: 100, month_by_provider_eur: { deepseek: 60 }, mode: "soft" },
        subscription_limits: { five_hour_pct: 70, seven_day_pct: 80 },
      },
    },
  ],
};

describe("buildSentinelaSection", () => {
  const section = buildSentinelaSection(RPC, NOW);

  it("puts spend yesterday and this month against the sentinel's own caps", () => {
    expect(section.spend).toMatchObject({
      yesterday_eur: 1.2345,
      month_eur: 12.4,
      month_cap_eur: 100,
      cap_mode: "soft",
    });
    expect(section.spend.by_provider).toEqual([
      { provider: "deepseek", yesterday_eur: 1.2, month_eur: 12, month_cap_eur: 60 },
      { provider: "gemini", yesterday_eur: 0.0345, month_eur: 0.4, month_cap_eur: null },
    ]);
    expect(section.spend.by_agent[0]).toEqual({
      slug: "hermes-builder",
      yesterday_eur: 1.2345,
      month_eur: 11,
      month_budget_eur: 50,
    });
    expect(section.spend.by_agent[1]).toMatchObject({
      slug: "atlas",
      yesterday_eur: 0,
      month_budget_eur: null,
    });
    expect(section.spend.by_project.map((p) => p.name)).toEqual([null, "torrelume"]);
    expect(section.spend.by_project.map((p) => p.kind)).toEqual(["none", "project"]);
  });

  it("spend per project goes through the mandate: one project, several, none", () => {
    const multi = "22222222-0000-4000-8000-000000000001";
    const bare = "33333333-0000-4000-8000-000000000001";
    const attributed = buildSentinelaSection(
      {
        ...RPC,
        spend: {
          yesterday: {
            total_eur: 0.5,
            by_project: [
              { project_id: "p1", name: "torrelume", eur: 0.2 },
              {
                project_id: null,
                name: null,
                mandate_id: multi,
                mandate_slug: "builder-1",
                mandate_projects: 2,
                eur: 0.3,
              },
            ],
          },
          month: {
            total_eur: 4.5,
            by_project: [
              { project_id: "p1", name: "torrelume", eur: 1 },
              {
                project_id: null,
                name: null,
                mandate_id: multi,
                mandate_slug: "builder-1",
                mandate_projects: 2,
                eur: 2,
              },
              {
                project_id: null,
                name: null,
                mandate_id: bare,
                mandate_slug: null,
                mandate_projects: 0,
                eur: 1.25,
              },
              { project_id: null, name: null, eur: 0.25 },
            ],
          },
        },
      },
      NOW,
    );
    expect(attributed.spend.by_project).toEqual([
      {
        name: "vários projetos (mandato builder-1)",
        kind: "mandate",
        yesterday_eur: 0.3,
        month_eur: 2,
      },
      {
        name: "nenhum projeto (mandato 33333333)",
        kind: "mandate",
        yesterday_eur: 0,
        month_eur: 1.25,
      },
      { name: "torrelume", kind: "project", yesterday_eur: 0.2, month_eur: 1 },
      { name: null, kind: "none", yesterday_eur: 0, month_eur: 0.25 },
    ]);
    expect(sentinelaSectionSchema.safeParse(attributed).success).toBe(true);
  });

  it("writes sub-cent spend with 4 decimals in Atlas' sentence, never 0,00 € (e2e issue 6)", () => {
    const tiny = buildSentinelaSection(
      {
        ...RPC,
        spend: { yesterday: { total_eur: 0.0023 }, month: { total_eur: 0.0023 } },
        heartbeats: [
          {
            service: "sentinel",
            beat_at: "2026-11-12T08:29:50Z",
            detail: { ok: true, caps: { month_total_eur: 0.002, mode: "hard" } },
          },
        ],
      },
      NOW,
    );
    expect(sentinelaTextPt(tiny)).toMatch(
      /^Sentinela: API ontem 0,0023\s€, este mês 0,0023\s€ de 0,0020\s€;/,
    );
  });

  it("carries the latest subscription sample with the limits it is judged by", () => {
    expect(section.subscription).toEqual({
      occurred_at: "2026-11-12T08:20:00Z",
      five_hour_pct: 42,
      seven_day_pct: 17,
      resets_at: "2026-11-12T11:00:00Z",
      seven_day_resets_at: "2026-11-16T07:00:00Z",
      limits: { five_hour_pct: 70, seven_day_pct: 80 },
    });
  });

  it("splits refused attempts into scope (out of mandate) and ordinary", () => {
    expect(section.refused).toMatchObject({
      scope: 4,
      after_pause: 6,
      ordinary: 7,
      unknown_key: 1,
    });
    expect(section.refused.top[0]).toMatchObject({
      reason: "project_not_in_mandate",
      kind: "scope",
    });
    expect(section.refused.top.at(-1)).toMatchObject({ reason: "invalid_input", kind: "ordinary" });
  });

  it("counts gateway calls to a stopped key (refused_paused) under depois de pausa, never out of mandate", () => {
    const raw = structuredClone(RPC);
    raw.refused.gateway_total = 6;
    raw.refused.gateway_by_outcome = [
      { outcome: "refused_mandate", count: 1 },
      { outcome: "refused_budget", count: 1 },
      { outcome: "refused_paused", count: 4 },
    ];
    raw.refused.gateway = [
      { mandate_id: M1, slug: "hermes-builder", outcome: "refused_paused", count: 4 },
      { mandate_id: M1, slug: "hermes-builder", outcome: "refused_mandate", count: 1 },
    ];
    const s = buildSentinelaSection(raw, NOW);
    // 6 audit after-pause + 4 gateway refused_paused; scope unchanged (3 audit + 1 refused_mandate).
    expect(s.refused).toMatchObject({ scope: 4, after_pause: 10, ordinary: 7 });
    expect(s.refused.top.find((t) => t.reason === "refused_paused")).toMatchObject({
      kind: "after_pause",
      count: 4,
    });
    expect(sentinelaTextPt(s)).toContain("10 chamadas depois de pausa");
  });

  it("lists mandates expiring, open events and stale services", () => {
    expect(section.expiring).toHaveLength(1);
    expect(section.events.open).toEqual({ digest: 2, alert: 1, critical: 1 });
    expect(section.services.find((s) => s.service === "reconciler")).toMatchObject({
      ok: false,
      age_minutes: 90,
    });
    expect(section.services.find((s) => s.service === "sentinel")).toMatchObject({ ok: true });
  });

  it("degrades to an empty, valid section on garbage", () => {
    const empty = buildSentinelaSection(
      { spend: "x", refused: null, heartbeats: [{ nonsense: 1 }] },
      NOW,
    );
    expect(sentinelaSectionSchema.safeParse(empty).success).toBe(true);
    expect(empty.spend).toMatchObject({
      yesterday_eur: 0,
      month_eur: 0,
      month_cap_eur: null,
      cap_mode: null,
    });
    expect(empty.subscription).toBeNull();
  });

  it("says it in one pt-PT sentence", () => {
    // Intl writes a no-break space before €.
    expect(sentinelaTextPt(section).replace(/\u00a0/g, " ")).toBe(
      "Sentinela: API ontem 1,23 €, este mês 12,40 € de 100,00 € (limite suave); subscrição 5h 42 %, 7d 17 %; " +
        "4 pedidos recusados fora do mandato ontem; 6 chamadas depois de pausa; 7 erros comuns; 1 mandato expira em 7 dias; " +
        "4 eventos abertos (1 crítico, 1 alerta); sem sinal: reconciler.",
    );
  });
});

describe("the 08:30 briefing carries the Sentinela section", () => {
  const base = {
    now: NOW,
    agents: [],
    projects: [],
    openTasks: [],
    pendingApprovals: [],
    approvalTasks: [],
    notifications: [],
  };

  it("adds the section and ends text_pt with its sentence", () => {
    const briefing = buildBriefing({ ...base, sentinela: buildSentinelaSection(RPC, NOW) });
    expect(briefing.sentinela?.spend.month_eur).toBe(12.4);
    expect(briefing.text_pt).toMatch(/^Tudo em ordem: .* Sentinela: API ontem/);
    expect(briefing.text_pt.length).toBeLessThanOrEqual(600);
  });

  it("is null (and text_pt unchanged) without it", () => {
    const briefing = buildBriefing(base);
    expect(briefing.sentinela).toBeNull();
    expect(briefing.text_pt).not.toContain("Sentinela");
  });
});
