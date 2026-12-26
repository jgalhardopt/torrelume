/**
 * @vitest-environment node
 *
 * The refusal classification behind the out-of-mandate rule: only scope refusals count; calls after
 * a pause are their own briefing number; bad input, missing things, rate limits and other errors
 * are ordinary.
 */
import { describe, expect, it } from "vitest";

import {
  AFTER_PAUSE_GATEWAY_OUTCOMES,
  AFTER_PAUSE_REASONS,
  classifyGatewayRefusal,
  classifyRefusal,
  SCOPE_GATEWAY_OUTCOMES,
  SCOPE_REASONS,
} from "./refusals";

describe("classifyRefusal", () => {
  it.each(["capability_missing", "project_not_in_mandate", "task_not_in_mandate"])(
    "%s is a scope refusal (counts toward the out-of-mandate rule)",
    (reason) => {
      expect(classifyRefusal(reason)).toBe("scope");
    },
  );

  // "chamadas depois de pausa" — e.g. the Claude Code status line after "Parar tudo".
  it.each([
    "mandate_paused",
    "mandate_expired",
    "mandate_revoked",
    "key_revoked",
    "key_suspended",
    "agent_inactive",
  ])("%s is a call after a pause (briefing only, never the out-of-mandate rule)", (reason) => {
    expect(classifyRefusal(reason)).toBe("after_pause");
    expect(SCOPE_REASONS.has(reason)).toBe(false);
  });

  it.each([
    "no_mandate",
    "invalid_input",
    "invalid_title",
    "invalid_idempotency_key",
    "invalid_evidence_url",
    "not_found",
    "task_not_in_project",
    "parent_not_in_project",
    "series_not_in_project",
    "unknown_assignee",
    "unknown_tool",
    "rate_limited",
    "idempotency_conflict",
    "task_archived",
    "task_is_hitl",
    "internal_error",
    "refused",
    "something_new",
  ])("%s is ordinary (digest statistic only)", (reason) => {
    expect(classifyRefusal(reason)).toBe("ordinary");
  });

  it("treats a missing reason as ordinary", () => {
    expect(classifyRefusal(null)).toBe("ordinary");
    expect(classifyRefusal(undefined)).toBe("ordinary");
  });

  it("splits every mandate_authorize refusal: scope, after a pause, or nothing to pause", () => {
    // Migrations 042 and 080: unknown_key, key_revoked, key_suspended, no_mandate, mandate_<status>,
    // agent_inactive, capability_missing, project_not_in_mandate.
    expect([...SCOPE_REASONS].sort()).toEqual([
      "capability_missing",
      "project_not_in_mandate",
      "task_not_in_mandate",
    ]);
    expect([...AFTER_PAUSE_REASONS].sort()).toEqual([
      "agent_inactive",
      "key_revoked",
      "key_suspended",
      "mandate_expired",
      "mandate_paused",
      "mandate_revoked",
    ]);
    expect(classifyRefusal("unknown_key")).toBe("ordinary");
  });
});

describe("classifyGatewayRefusal", () => {
  it("a model or provider outside the mandate counts; budget and rate refusals do not", () => {
    expect(classifyGatewayRefusal("refused_mandate")).toBe("scope");
    expect(classifyGatewayRefusal("refused_budget")).toBe("ordinary");
    expect(classifyGatewayRefusal("refused_rate")).toBe("ordinary");
    expect(classifyGatewayRefusal("error")).toBe("ordinary");
    expect(classifyGatewayRefusal("ok")).toBe("ordinary");
    expect(classifyGatewayRefusal(null)).toBe("ordinary");
    expect(classifyGatewayRefusal(undefined)).toBe("ordinary");
  });

  // A call to a known key that was disabled by a pause
  // or "Parar tudo", or expired, is a call after a pause, never a scope refusal.
  it("a call to a stopped key (refused_paused) is after_pause, never scope", () => {
    expect(classifyGatewayRefusal("refused_paused")).toBe("after_pause");
    expect(SCOPE_GATEWAY_OUTCOMES.has("refused_paused")).toBe(false);
  });

  it("the out-of-mandate rule's gateway set is refused_mandate alone; after_pause is refused_paused alone", () => {
    expect([...SCOPE_GATEWAY_OUTCOMES]).toEqual(["refused_mandate"]);
    expect([...AFTER_PAUSE_GATEWAY_OUTCOMES]).toEqual(["refused_paused"]);
  });
});
