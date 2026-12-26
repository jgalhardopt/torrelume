import { describe, expect, it } from "vitest";

import { generateApiKey } from "@/lib/crypto/tokens";

import {
  defaultMandateTtlDays,
  mandateCapabilitySchema,
  mandateFromTemplate,
  mandateInputSchema,
  mandateRefusalReasonSchema,
  mandateRoleSchema,
  mandateSchema,
  mandateStatusSchema,
  mandateTemplateSchema,
  mintMandateKeyResultSchema,
  modelIdSchema,
  sentinelLeverResultSchema,
  type MandateTemplate,
} from "./mandate";

const AGENT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PROJECT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const PROJECT_B = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const MANDATE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const NOW = "2026-11-11T09:00:00.000000+00:00";

const builder: MandateTemplate = {
  role: "builder",
  label: "Builder",
  description: "",
  capabilities: ["project.read", "task.read", "task.write", "note.write", "report.write"],
  allowed_models: ["deepseek-v4-pro", "deepseek-flash"],
  eur_per_run: 1,
  eur_per_day: 5,
  eur_per_month: 50,
  tokens_per_minute: 200_000,
  meter: "api",
  updated_at: NOW,
};

describe("capability catalogue (ADR-0021 D3)", () => {
  it("is exactly the eleven capabilities, nothing that decides approvals or touches mandates", () => {
    expect(mandateCapabilitySchema.options).toEqual([
      "project.read",
      "task.read",
      "task.write",
      "note.write",
      "report.write",
      "phase.write",
      "approval.request",
      "check.report",
      "session.open",
      "calendar.read",
      "calendar.write",
    ]);
  });

  it.each(["approval.decide", "mandate.write", "key.mint", "project.all", "*"])(
    "rejects %s",
    (cap) => {
      expect(mandateCapabilitySchema.safeParse(cap).success).toBe(false);
    },
  );

  it("mirrors the status and role enums", () => {
    expect(mandateStatusSchema.options).toEqual(["active", "paused", "revoked", "expired"]);
    expect(mandateRoleSchema.options).toEqual([
      "builder",
      "reviewer",
      "checker",
      "coordinator",
      "mac_sessions",
      "ci_claude",
    ]);
  });
});

describe("defaultMandateTtlDays", () => {
  it("is 90 days for loops (checker) and 30 for every other role", () => {
    expect(defaultMandateTtlDays("checker")).toBe(90);
    for (const role of [
      "builder",
      "reviewer",
      "coordinator",
      "mac_sessions",
      "ci_claude",
    ] as const) {
      expect(defaultMandateTtlDays(role)).toBe(30);
    }
    expect(defaultMandateTtlDays(null)).toBe(30);
  });
});

describe("modelIdSchema", () => {
  it.each([
    "deepseek-flash",
    "google/gemini-3.1-flash-lite",
    "claude-opus-5-6",
    "qwen3-coder:free",
  ])("accepts %s", (id) => expect(modelIdSchema.safeParse(id).success).toBe(true));
  it.each(["", "rm -rf /", "-flag", "a".repeat(121), "model;drop"])("rejects %s", (id) => {
    expect(modelIdSchema.safeParse(id).success).toBe(false);
  });
});

describe("mandateInputSchema", () => {
  const base = {
    agent_id: AGENT,
    project_ids: [PROJECT],
    capabilities: ["task.read"],
    allowed_models: ["deepseek-flash"],
    eur_per_month: 50,
  };

  it("accepts a minimal mandate and fills the defaults", () => {
    const parsed = mandateInputSchema.parse(base);
    expect(parsed.meter).toBe("api");
    expect(parsed.role).toBeNull();
    expect(parsed.eur_per_day).toBeNull();
    expect(parsed.expires_at).toBeUndefined();
  });

  it("allows an empty project list (= no project) and has no wildcard", () => {
    expect(mandateInputSchema.safeParse({ ...base, project_ids: [] }).success).toBe(true);
    expect(mandateInputSchema.safeParse({ ...base, project_ids: ["*"] }).success).toBe(false);
    expect(mandateInputSchema.safeParse({ ...base, project_ids: "all" }).success).toBe(false);
  });

  it.each([
    ["eur_per_run", -1],
    ["eur_per_day", -0.01],
    ["eur_per_month", -5],
    ["tokens_per_minute", -1],
    ["tokens_per_minute", 0],
    ["tokens_per_minute", 1.5],
  ])("rejects %s = %s", (field, value) => {
    expect(mandateInputSchema.safeParse({ ...base, [field]: value }).success).toBe(false);
  });

  it("rejects NaN and infinite budgets (NaN passes >= 0 in SQL; the database refuses it too)", () => {
    for (const field of ["eur_per_run", "eur_per_day", "eur_per_month"]) {
      expect(mandateInputSchema.safeParse({ ...base, [field]: Number.NaN }).success).toBe(false);
      expect(mandateInputSchema.safeParse({ ...base, [field]: Infinity }).success).toBe(false);
    }
  });

  it("rejects budgets out of order", () => {
    expect(mandateInputSchema.safeParse({ ...base, eur_per_run: 6, eur_per_day: 5 }).success).toBe(
      false,
    );
    expect(
      mandateInputSchema.safeParse({ ...base, eur_per_day: 60, eur_per_month: 50 }).success,
    ).toBe(false);
    expect(
      mandateInputSchema.safeParse({ ...base, eur_per_run: 9, eur_per_month: 5 }).success,
    ).toBe(false);
  });

  it("refuses a € budget on the subscription meter", () => {
    const result = mandateInputSchema.safeParse({
      ...base,
      meter: "subscription",
      eur_per_month: 1,
    });
    expect(result.success).toBe(false);
  });

  it("an API mandate lists its models and has a day or month cap", () => {
    const capless = { ...base, eur_per_month: null };
    expect(mandateInputSchema.safeParse(capless).success).toBe(false);
    expect(mandateInputSchema.safeParse({ ...capless, eur_per_day: 2 }).success).toBe(true);
    expect(mandateInputSchema.safeParse({ ...base, allowed_models: [] }).success).toBe(false);
    expect(
      mandateInputSchema.safeParse({
        ...base,
        meter: "subscription",
        eur_per_month: null,
        allowed_models: [],
      }).success,
    ).toBe(true);
  });

  it("rejects duplicates, unknown capabilities and bad model ids", () => {
    expect(mandateInputSchema.safeParse({ ...base, project_ids: [PROJECT, PROJECT] }).success).toBe(
      false,
    );
    expect(
      mandateInputSchema.safeParse({ ...base, capabilities: ["approval.decide"] }).success,
    ).toBe(false);
    expect(
      mandateInputSchema.safeParse({ ...base, allowed_models: ["rm -rf /"], eur_per_day: 1 })
        .success,
    ).toBe(false);
  });

  it("checks an explicit expiry: future, at most 366 days", () => {
    const day = 86_400_000;
    const at = (ms: number) => new Date(Date.now() + ms).toISOString();
    expect(mandateInputSchema.safeParse({ ...base, expires_at: at(7 * day) }).success).toBe(true);
    expect(mandateInputSchema.safeParse({ ...base, expires_at: at(-60_000) }).success).toBe(false);
    expect(mandateInputSchema.safeParse({ ...base, expires_at: at(367 * day) }).success).toBe(
      false,
    );
  });
});

describe("mandateFromTemplate", () => {
  it("takes the template's grant and Alex's agent and projects", () => {
    const mandate = mandateFromTemplate(builder, {
      agent_id: AGENT,
      project_ids: [PROJECT, PROJECT_B, PROJECT],
    });
    expect(mandate).toMatchObject({
      agent_id: AGENT,
      role: "builder",
      project_ids: [PROJECT, PROJECT_B],
      capabilities: builder.capabilities,
      allowed_models: builder.allowed_models,
      eur_per_day: 5,
      meter: "api",
    });
    expect(mandate.expires_at).toBeUndefined();
  });

  it("never adds projects the caller did not pick", () => {
    expect(mandateFromTemplate(builder, { agent_id: AGENT, project_ids: [] }).project_ids).toEqual(
      [],
    );
  });

  it("works for a subscription template without budgets", () => {
    const mac: MandateTemplate = {
      ...builder,
      role: "mac_sessions",
      allowed_models: ["claude-opus-5-6"],
      eur_per_run: null,
      eur_per_day: null,
      eur_per_month: null,
      tokens_per_minute: null,
      meter: "subscription",
    };
    expect(mandateFromTemplate(mac, { agent_id: AGENT, project_ids: [PROJECT] }).meter).toBe(
      "subscription",
    );
  });
});

describe("row schemas", () => {
  const row = {
    id: MANDATE,
    agent_id: AGENT,
    role: "checker",
    project_ids: [PROJECT],
    capabilities: ["project.read", "check.report"],
    allowed_models: ["claude-haiku-5-5"],
    eur_per_run: 0.2,
    eur_per_day: 1,
    eur_per_month: 15,
    tokens_per_minute: 100_000,
    meter: "api",
    expires_at: "2027-02-09T09:00:00+00:00",
    status: "active",
    paused_reason: null,
    status_changed_at: null,
    gateway_key_id: "vk-01JC7Q",
    created_by: null,
    created_at: NOW,
    updated_at: NOW,
  };

  it("accepts a mandates row as PostgREST returns it", () => {
    expect(mandateSchema.safeParse(row).success).toBe(true);
  });

  it("accepts a template and refuses one with € on the subscription meter", () => {
    expect(mandateTemplateSchema.safeParse(builder).success).toBe(true);
    expect(
      mandateTemplateSchema.safeParse({ ...builder, meter: "subscription", eur_per_run: 1 })
        .success,
    ).toBe(false);
  });
});

describe("RPC results", () => {
  it("mint_mandate_key returns a key of the gsk_ format", () => {
    const key = generateApiKey();
    const result = {
      id: MANDATE,
      key,
      prefix: key.slice(0, 8),
      name: "mandate:dev:builder",
      mandate_id: MANDATE,
      agent_id: AGENT,
      expires_at: "2026-12-11T09:00:00.123456+00:00",
    };
    expect(mintMandateKeyResultSchema.safeParse(result).success).toBe(true);
    expect(mintMandateKeyResultSchema.safeParse({ ...result, key: "gsk_short" }).success).toBe(
      false,
    );
  });

  it("sentinel levers report what changed", () => {
    expect(
      sentinelLeverResultSchema.safeParse({ changed: true, mandate_id: MANDATE, status: "paused" })
        .success,
    ).toBe(true);
    expect(
      sentinelLeverResultSchema.safeParse({ changed: false, mandate_id: MANDATE, status: null })
        .success,
    ).toBe(true);
  });

  it("names every refusal mandate_authorize can give", () => {
    expect(mandateRefusalReasonSchema.options).toContain("project_not_in_mandate");
    expect(mandateRefusalReasonSchema.safeParse("mandate_active").success).toBe(false);
  });
});
