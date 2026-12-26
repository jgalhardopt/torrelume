/**
 * @vitest-environment node
 *
 * The ledger puller tells a STOPPED gateway key apart from a call
 * outside the mandate. Bifrost's refusal types and wording were recorded from Bifrost v2.4:
 * a known key disabled by a pause or "Parar tudo", or expired → `refused_paused` ("chamadas depois
 * de pausa", never the out-of-mandate rule); a model or provider the live key does not allow, and a
 * key Bifrost does not know at all (a probe, a stolen or a garbage key as much as a deleted one) →
 * `refused_mandate`. The rest of the mapping is covered in gateway.test.ts.
 */
import { describe, expect, it } from "vitest";

import { pickLogRow, type BifrostLogRow } from "./bifrost";
import { classifyOutcome, mapLogRow } from "./ledger";
import { classifyGatewayRefusal } from "./refusals";
import { NOW } from "./test-fixtures";

const MANDATE = "11111111-0000-4000-8000-0000000000e1";

/** A refused call as `GET /api/logs` lists it (status error, no usage, no cost). */
function refused(fields: Record<string, unknown>): BifrostLogRow {
  const row = pickLogRow({
    id: "log-refused-1",
    timestamp: "2026-11-12T11:25:36.678314218Z",
    provider: "deepseek",
    model: "deepseek-v4-flash",
    status: "error",
    latency: 0.4,
    virtual_key_id: "vk-builder",
    ...fields,
  });
  if (row === null) throw new Error("fixture row did not parse");
  return row;
}

describe("classifyOutcome: Bifrost's refusal types", () => {
  it.each([
    ["access_blocked", "refused_paused"], // 403 "virtual key is inactive" / "… has expired"
    ["access_not_found", "refused_mandate"], // 401 a key Bifrost does not know: stays suspicious
    ["model_blocked", "refused_mandate"], // 403 a model the live key does not allow
    ["provider_blocked", "refused_mandate"], // 403 a provider the live key does not list
    ["virtual_key_required", "refused_mandate"], // 401 no key at all (never attributed)
    ["budget_exceeded", "refused_budget"], // 402
    ["token_limited", "refused_rate"], // 429 tokens per minute
    ["request_limited", "refused_rate"], // 429 requests per minute
    ["rate_limited", "refused_rate"],
    ["something_new", "error"],
  ])("error_details.type %s → %s", (type, outcome) => {
    expect(classifyOutcome(refused({ error_details: { type } }))).toBe(outcome);
  });

  it("the type wins over the wording", () => {
    expect(
      classifyOutcome(
        refused({
          error_details: { type: "model_blocked" },
          content_summary: "virtual key is inactive",
        }),
      ),
    ).toBe("refused_mandate");
  });
});

describe("classifyOutcome: Bifrost's wording, for list rows without a type", () => {
  it.each([
    ["virtual key is inactive", "refused_paused"],
    ["Virtual key has expired", "refused_paused"],
    ["The provided credential does not exist or has been revoked.", "refused_mandate"],
    ["Model 'deepseek-v4-pro' is not allowed for virtual key 'm-1'", "refused_mandate"],
    ["provider anthropic is not allowed for this virtual key", "refused_mandate"],
    ["virtual key is required", "refused_mandate"],
    ["Budget exceeded: 0.0023 of 0.002 dollars", "refused_budget"],
    ["token limit exceeded (3000/3000, resets every 1m)", "refused_rate"],
    ["upstream 500", "error"],
  ])("%s → %s", (summary, outcome) => {
    expect(classifyOutcome(refused({ content_summary: summary }))).toBe(outcome);
  });

  it("a scope refusal is never read as a stop, even when the key's name looks like one", () => {
    expect(
      classifyOutcome(
        refused({
          content_summary: "Model 'x' is not allowed for virtual key 'virtual key is inactive'",
        }),
      ),
    ).toBe("refused_mandate");
  });
});

describe("mapLogRow: the integrator's mapping, one refusal at a time", () => {
  const ctx = { mandateId: MANDATE, meter: "api" as const };
  const outcomeOf = (fields: Record<string, unknown>) => {
    const mapped = mapLogRow(refused(fields), ctx, NOW);
    return "record" in mapped ? mapped.record.p_outcome : null;
  };

  it("access_blocked (a known key, inactive or expired) → refused_paused, after_pause", () => {
    for (const summary of ["virtual key is inactive", "virtual key has expired"]) {
      const outcome = outcomeOf({
        error_details: { type: "access_blocked" },
        content_summary: summary,
      });
      expect(outcome).toBe("refused_paused");
      expect(classifyGatewayRefusal(outcome)).toBe("after_pause");
    }
  });

  it("access_not_found (a key Bifrost does not know: probe, stolen, garbage or deleted) → refused_mandate, scope", () => {
    for (const fields of [
      { error_details: { type: "access_not_found" } },
      { content_summary: "The provided credential does not exist or has been revoked." },
    ]) {
      const outcome = outcomeOf(fields);
      expect(outcome).toBe("refused_mandate");
      expect(classifyGatewayRefusal(outcome)).toBe("scope");
    }
  });

  it("model_blocked → refused_mandate, scope", () => {
    const outcome = outcomeOf({ error_details: { type: "model_blocked" } });
    expect(outcome).toBe("refused_mandate");
    expect(classifyGatewayRefusal(outcome)).toBe("scope");
  });

  it("provider_blocked → refused_mandate, scope", () => {
    const outcome = outcomeOf({ error_details: { type: "provider_blocked" } });
    expect(outcome).toBe("refused_mandate");
    expect(classifyGatewayRefusal(outcome)).toBe("scope");
  });
});

describe("mapLogRow: a call to a stopped key", () => {
  it("is recorded under its mandate as refused_paused, at €0, and the briefing calls it after_pause", () => {
    const mapped = mapLogRow(
      refused({ content_summary: "virtual key is inactive" }),
      { mandateId: MANDATE, meter: "api" },
      NOW,
    );
    expect(mapped).toMatchObject({
      record: {
        p_source: "gateway",
        p_mandate_id: MANDATE,
        p_outcome: "refused_paused",
        p_cost_eur: 0,
        p_input_tokens: 0,
        p_output_tokens: 0,
      },
    });
    const outcome = "record" in mapped ? mapped.record.p_outcome : null;
    expect(classifyGatewayRefusal(outcome)).toBe("after_pause");
  });

  it("a model outside the mandate stays refused_mandate, which the out-of-mandate rule counts", () => {
    const mapped = mapLogRow(
      refused({ error_details: { type: "model_blocked" } }),
      { mandateId: MANDATE, meter: "api" },
      NOW,
    );
    const outcome = "record" in mapped ? mapped.record.p_outcome : null;
    expect(outcome).toBe("refused_mandate");
    expect(classifyGatewayRefusal(outcome)).toBe("scope");
  });
});
