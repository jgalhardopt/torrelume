import { describe, expect, it } from "vitest";

import {
  EVIDENCE_URL_RE,
  evidenceUrlSchema,
  agentSetPhaseResultSchema,
  phaseHistorySchema,
  phaseSetInputSchema,
  PROJECT_PHASE_FLOW,
  projectPhaseSchema,
  projectPhaseStateSchema,
  REPORT_BODY_MAX,
  reportInputSchema,
  reportSchema,
} from "./report";

const PROJECT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const REPORT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SERIES = "99999999-9999-4999-8999-999999999999";
const NOW = "2026-11-11T09:00:00+00:00";

describe("project phase", () => {
  it("is the ADR-0021 D6 flow plus paused", () => {
    expect(projectPhaseSchema.options).toEqual([...PROJECT_PHASE_FLOW, "paused"]);
    expect(PROJECT_PHASE_FLOW).toEqual([
      "idea",
      "discovery",
      "proposal",
      "build",
      "review",
      "launch",
      "maintain",
    ]);
  });

  it("accepts the phase columns of a project", () => {
    expect(
      projectPhaseStateSchema.safeParse({
        phase: "build",
        phase_note: "Schema done; next: gateway",
        phase_updated_at: NOW,
        phase_updated_by: "agent:dev",
      }).success,
    ).toBe(true);
    expect(
      projectPhaseStateSchema.safeParse({
        phase: "idea",
        phase_note: "x".repeat(501),
        phase_updated_at: null,
        phase_updated_by: null,
      }).success,
    ).toBe(false);
  });
});

describe("phaseSetInputSchema (MCP phase_set)", () => {
  it("accepts a phase with a note and an https evidence link", () => {
    expect(
      phaseSetInputSchema.safeParse({
        project_id: PROJECT,
        phase: "review",
        note: "PR open",
        evidence_url: "https://github.com/example-owner/torrelume/pull/99",
      }).success,
    ).toBe(true);
  });

  it.each([
    "http://example.com/x",
    "javascript:alert(1)",
    "ftp://x.y/z",
    "https:javascript:alert(1)",
    "https://x.y/\n<script>alert(1)</script>",
    'https://x.y/"onmouseover',
    "https://x y/z",
    "https://a.b",
  ])("rejects evidence %s", (url) => {
    expect(
      phaseSetInputSchema.safeParse({ project_id: PROJECT, phase: "review", evidence_url: url })
        .success,
    ).toBe(false);
  });

  it("rejects an unknown phase and a note over 500", () => {
    expect(phaseSetInputSchema.safeParse({ project_id: PROJECT, phase: "done" }).success).toBe(
      false,
    );
    expect(
      phaseSetInputSchema.safeParse({ project_id: PROJECT, phase: "build", note: "x".repeat(501) })
        .success,
    ).toBe(false);
  });
});

describe("evidence link: same rule and length as the database", () => {
  it("accepts 12 characters, refuses 11", () => {
    expect(evidenceUrlSchema.safeParse("https://a.bc").success).toBe(true);
    expect(evidenceUrlSchema.safeParse("https://a.b").success).toBe(false);
    expect(EVIDENCE_URL_RE.source).toBe('^https:\\/\\/[^\\s<>"]+$');
  });
});

describe("agentSetPhaseResultSchema", () => {
  it("parses an allowed change", () => {
    const parsed = agentSetPhaseResultSchema.parse({
      ok: true,
      project_id: PROJECT,
      from: "idea",
      to: "build",
      changed: true,
    });
    expect(parsed.ok && parsed.to).toBe("build");
  });

  it.each([
    "capability_missing",
    "project_not_in_mandate",
    "mandate_expired",
    "mandate_paused",
    "invalid_note",
  ])("parses the refusal %s", (reason) => {
    expect(agentSetPhaseResultSchema.safeParse({ ok: false, reason }).success).toBe(true);
  });

  it("rejects a reason the database never gives", () => {
    expect(agentSetPhaseResultSchema.safeParse({ ok: false, reason: "nope" }).success).toBe(false);
  });
});

describe("phase history", () => {
  it("accepts a history row", () => {
    expect(
      phaseHistorySchema.safeParse({
        id: 1,
        project_id: PROJECT,
        from_phase: "idea",
        to_phase: "build",
        note: null,
        evidence_url: "https://github.com/x/y/pull/1",
        actor: "agent:dev",
        mandate_id: null,
        changed_at: NOW,
      }).success,
    ).toBe(true);
  });
});

describe("reports", () => {
  const row = {
    id: REPORT,
    series_id: SERIES,
    version: 1,
    project_id: PROJECT,
    task_id: null,
    title: "Export build report",
    body_md: "# Done",
    superseded_by: null,
    author_kind: "agent",
    author_agent_id: null,
    author_mandate_id: null,
    created_at: NOW,
  };

  it("accepts a report row", () => {
    expect(reportSchema.safeParse(row).success).toBe(true);
  });

  it("caps the body at 200 000 characters", () => {
    expect(REPORT_BODY_MAX).toBe(200_000);
    expect(
      reportInputSchema.safeParse({ project_id: PROJECT, title: "t", body_md: "x".repeat(200_000) })
        .success,
    ).toBe(true);
    expect(
      reportInputSchema.safeParse({ project_id: PROJECT, title: "t", body_md: "x".repeat(200_001) })
        .success,
    ).toBe(false);
  });

  it("a report cannot supersede itself, and Alex's names no agent", () => {
    expect(reportSchema.safeParse({ ...row, superseded_by: REPORT }).success).toBe(false);
    expect(
      reportSchema.safeParse({
        ...row,
        author_kind: "owner",
        author_agent_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      }).success,
    ).toBe(false);
  });
});
