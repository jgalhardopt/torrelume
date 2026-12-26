import { describe, expect, it } from "vitest";

import {
  JSON_OBJECT_MAX_BYTES,
  jsonbTextByteLength,
  USAGE_SOURCES_BY_LOGIN,
  appendAuditInputSchema,
  auditActorKindSchema,
  auditRowSchema,
  dottedIdSchema,
  keyPrefixSchema,
  recordUsageInputSchema,
  recordUsageResultSchema,
  sentinelActionSchema,
  sentinelEventInsertSchema,
  sentinelEventSchema,
  sentinelSeveritySchema,
  spendPeriodSchema,
  usageOutcomeSchema,
  usageRowSchema,
  usageSourceSchema,
} from "./ledger";

const MANDATE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = "2026-11-11T09:00:00.123456+00:00";

describe("enums mirror the database", () => {
  it("usage", () => {
    expect(usageSourceSchema.options).toEqual([
      "gateway",
      "claude_statusline",
      "otel",
      "provider_report",
      // ADR-0029 D6, migration 122 — an Atlas call's ledger row.
      "atlas_call",
    ]);
    expect(usageOutcomeSchema.options).toEqual([
      "ok",
      "refused_budget",
      "refused_rate",
      "refused_mandate",
      // A call to a stopped gateway key.
      "refused_paused",
      "error",
    ]);
  });
  it("audit and sentinel", () => {
    expect(auditActorKindSchema.options).toEqual([
      "owner",
      "agent",
      "sentinel",
      "gateway",
      "system",
    ]);
    expect(sentinelSeveritySchema.options).toEqual(["digest", "alert", "critical"]);
    expect(sentinelActionSchema.options).toEqual([
      "none",
      "paused_mandate",
      "paused_all",
      "kill_switch",
    ]);
  });
});

describe("dotted ids and key prefixes", () => {
  it.each(["phase.set", "mandate.key_mint", "spend.mandate.day_80"])("accepts %s", (id) => {
    expect(dottedIdSchema.safeParse(id).success).toBe(true);
  });
  it.each(["", "Phase.set", "phase..set", "phase.set.", "a".repeat(65), "drop table"])(
    "rejects %s",
    (id) => expect(dottedIdSchema.safeParse(id).success).toBe(false),
  );
  it("a key prefix is gsk_ + 4 chars, never more of the key", () => {
    expect(keyPrefixSchema.safeParse("gsk_AbC1").success).toBe(true);
    expect(keyPrefixSchema.safeParse("gsk_AbC1d").success).toBe(false);
  });
});

describe("usage rows", () => {
  const api = {
    id: 1,
    occurred_at: NOW,
    recorded_at: NOW,
    mandate_id: MANDATE,
    agent_id: AGENT,
    project_id: null,
    meter: "api",
    provider: "deepseek",
    model: "deepseek-flash",
    input_tokens: 1200,
    output_tokens: 300,
    cached_tokens: 0,
    cost_eur: 0.0021,
    latency_ms: 840,
    outcome: "ok",
    five_hour_pct: null,
    seven_day_pct: null,
    resets_at: null,
    source: "gateway",
    external_id: "call-1",
  };

  it("accepts an api call row", () => {
    expect(usageRowSchema.safeParse(api).success).toBe(true);
  });

  it("accepts a subscription window sample and refuses € on it", () => {
    const sample = {
      ...api,
      meter: "subscription",
      provider: "anthropic",
      model: null,
      cost_eur: 0,
      five_hour_pct: 42.5,
      seven_day_pct: 61,
      resets_at: NOW,
      source: "claude_statusline",
    };
    expect(usageRowSchema.safeParse(sample).success).toBe(true);
    expect(usageRowSchema.safeParse({ ...sample, cost_eur: 0.5 }).success).toBe(false);
  });

  it("refuses window shares on the api meter and percentages over 100", () => {
    expect(usageRowSchema.safeParse({ ...api, five_hour_pct: 10 }).success).toBe(false);
    expect(
      usageRowSchema.safeParse({ ...api, meter: "subscription", cost_eur: 0, five_hour_pct: 101 })
        .success,
    ).toBe(false);
  });

  it("refuses negative tokens and cost", () => {
    expect(usageRowSchema.safeParse({ ...api, input_tokens: -1 }).success).toBe(false);
    expect(usageRowSchema.safeParse({ ...api, cost_eur: -0.01 }).success).toBe(false);
  });
});

describe("record_usage input", () => {
  it("fills token and cost defaults", () => {
    const parsed = recordUsageInputSchema.parse({
      p_source: "gateway",
      p_meter: "api",
      p_provider: "openrouter",
      p_mandate_id: MANDATE,
    });
    expect(parsed).toMatchObject({ p_input_tokens: 0, p_cost_eur: 0, p_outcome: "ok" });
  });

  it("applies the meter rules", () => {
    expect(
      recordUsageInputSchema.safeParse({
        p_source: "claude_statusline",
        p_meter: "subscription",
        p_provider: "anthropic",
        p_cost_eur: 1,
      }).success,
    ).toBe(false);
    expect(
      recordUsageInputSchema.safeParse({
        p_source: "gateway",
        p_meter: "api",
        p_provider: "deepseek",
        p_seven_day_pct: 10,
      }).success,
    ).toBe(false);
  });

  it("parses the result and the spend period", () => {
    expect(recordUsageResultSchema.safeParse({ id: 7, duplicate: true }).success).toBe(true);
    expect(spendPeriodSchema.options).toEqual(["day", "month"]);
  });
});

describe("audit rows", () => {
  const row = {
    id: 1,
    occurred_at: NOW,
    actor_kind: "agent",
    actor_key_prefix: "gsk_AbC1",
    actor_mandate_id: MANDATE,
    actor_agent_id: AGENT,
    action: "phase.set",
    resource: "project:cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    project_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    outcome: "refused",
    reason: "project_not_in_mandate",
    request_id: null,
    ip: null,
    metadata: { phase: "build" },
  };

  it("accepts a refused agent call", () => {
    expect(auditRowSchema.safeParse(row).success).toBe(true);
  });

  it("a refusal carries its reason", () => {
    expect(auditRowSchema.safeParse({ ...row, reason: null }).success).toBe(false);
    expect(auditRowSchema.safeParse({ ...row, outcome: "allowed", reason: null }).success).toBe(
      true,
    );
  });

  it("append_audit cannot write as the sentinel or the gateway", () => {
    const input = { p_action: "mcp.task_list", p_outcome: "allowed" };
    expect(appendAuditInputSchema.safeParse({ ...input, p_actor_kind: "agent" }).success).toBe(
      true,
    );
    expect(appendAuditInputSchema.safeParse({ ...input, p_actor_kind: "sentinel" }).success).toBe(
      false,
    );
    expect(appendAuditInputSchema.safeParse({ ...input, p_actor_kind: "gateway" }).success).toBe(
      false,
    );
  });

  it("append_audit caps metadata and checks the ip", () => {
    const input = { p_actor_kind: "owner", p_action: "kill.switch", p_outcome: "allowed" };
    expect(appendAuditInputSchema.safeParse({ ...input, p_ip: "100.64.0.5" }).success).toBe(true);
    expect(appendAuditInputSchema.safeParse({ ...input, p_ip: "not-an-ip" }).success).toBe(false);
    expect(
      appendAuditInputSchema.safeParse({ ...input, p_metadata: { blob: "x".repeat(17_000) } })
        .success,
    ).toBe(false);
    expect(appendAuditInputSchema.safeParse({ ...input, p_outcome: "refused" }).success).toBe(
      false,
    );
  });
});

describe("sentinel events", () => {
  const event = {
    id: 3,
    created_at: NOW,
    rule: "spend.mandate.day_80",
    severity: "alert",
    subject_mandate_id: MANDATE,
    subject_agent_id: null,
    subject_project_id: null,
    detail: { spent_eur: 4.1, budget_eur: 5 },
    action_taken: "none",
    notified_at: NOW,
    resolved_at: null,
  };

  it("accepts an event row", () => {
    expect(sentinelEventSchema.safeParse(event).success).toBe(true);
  });

  it("the sentinel inserts without resolved_at (that is Alex's)", () => {
    expect(
      sentinelEventInsertSchema.safeParse({ rule: "runaway.task_loop", severity: "alert" }).success,
    ).toBe(true);
    expect(
      sentinelEventInsertSchema.safeParse({ rule: "x.y", severity: "digest", resolved_at: NOW })
        .success,
    ).toBe(false);
  });
});

describe("jsonbTextByteLength (matches octet_length(x::text))", () => {
  it.each([
    [{}, "{}"],
    [{ a: 1 }, '{"a": 1}'],
    [[1, 2], "[1, 2]"],
    [{ m: "é", n: [true, null] }, '{"m": "é", "n": [true, null]}'],
    [{ q: 'say "hi"\n' }, '{"q": "say \\"hi\\"\\n"}'],
  ])("%j is %s", (value, text) => {
    expect(jsonbTextByteLength(value)).toBe(new TextEncoder().encode(text).length);
  });

  it("counts UTF-8 bytes: 9000 × é is over the cap even though it is 9000 characters", () => {
    const value = { m: "é".repeat(9000) };
    expect(JSON.stringify(value).length).toBeLessThan(JSON_OBJECT_MAX_BYTES);
    expect(jsonbTextByteLength(value)).toBeGreaterThan(JSON_OBJECT_MAX_BYTES);
    expect(
      appendAuditInputSchema.safeParse({
        p_actor_kind: "agent",
        p_action: "mcp.task_list",
        p_outcome: "allowed",
        p_metadata: value,
      }).success,
    ).toBe(false);
  });
});

describe("record_usage guards", () => {
  const base = { p_source: "gateway", p_meter: "api", p_provider: "deepseek" };

  it("refuses NaN and infinite costs", () => {
    expect(recordUsageInputSchema.safeParse({ ...base, p_cost_eur: Number.NaN }).success).toBe(
      false,
    );
    expect(recordUsageInputSchema.safeParse({ ...base, p_cost_eur: Infinity }).success).toBe(false);
  });

  it("accepts occurred_at within 35 days and 5 minutes ahead, nothing beyond", () => {
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    const day = 86_400_000;
    expect(
      recordUsageInputSchema.safeParse({ ...base, p_occurred_at: at(-34 * day) }).success,
    ).toBe(true);
    expect(
      recordUsageInputSchema.safeParse({ ...base, p_occurred_at: at(-36 * day) }).success,
    ).toBe(false);
    expect(
      recordUsageInputSchema.safeParse({ ...base, p_occurred_at: at(6 * 60_000) }).success,
    ).toBe(false);
  });

  it("names which login writes which source", () => {
    expect(USAGE_SOURCES_BY_LOGIN.torrelume_gateway).toEqual(["gateway"]);
    expect(USAGE_SOURCES_BY_LOGIN.torrelume_sentinel).toEqual([
      "otel",
      "claude_statusline",
      "provider_report",
    ]);
  });
});
