/**
 * @vitest-environment node
 *
 * ADR-0026 D6, A1, A3 — the sentinel's "mail from a key that is not Atlas's" rule: one
 * refused mail call is already critical, once per key per Lisbon day, no pause (the sentinel has no
 * lever on a global key), and nothing secret-looking in what it writes.
 */
import { describe, expect, it } from "vitest";

import { isCapExempt, DEFAULT_SENTINEL_CONFIG } from "./config";
import { formatAlert } from "./alerts";
import { evaluate, mailNonAtlasKeyRule } from "./rules";
import { AGENT_A, NOW, snapshot } from "./test-fixtures";

const row = (
  overrides: Partial<{
    keyPrefix: string | null;
    agentId: string | null;
    count: number;
    lastAt: string;
  }> = {},
) => ({
  keyPrefix: "gsk_ab12cd34",
  agentId: AGENT_A,
  count: 1,
  lastAt: new Date(NOW.getTime() - 60_000).toISOString(),
  ...overrides,
});

describe("mail.non_atlas_key", () => {
  it("stays quiet without refusals, and when the part was not read", () => {
    expect(mailNonAtlasKeyRule(snapshot({ mailRefusals: [] }))).toEqual([]);
    expect(mailNonAtlasKeyRule(snapshot())).toEqual([]);
  });

  it("fires critical on the first refusal, with no pause and no mandate", () => {
    const [f, ...rest] = mailNonAtlasKeyRule(snapshot({ mailRefusals: [row()] }));
    expect(rest).toEqual([]);
    expect(f).toMatchObject({
      rule: "mail.non_atlas_key",
      severity: "critical",
      mandateId: null,
      agentId: AGENT_A,
      pause: null,
      dedupe: "mail.non_atlas_key:ab12cd34:2026-11-12",
    });
    expect(f?.summary).toContain("ab12cd34…");
    expect(f?.summary).toContain("1 vez");
  });

  it("says how many times, one finding per key", () => {
    const out = mailNonAtlasKeyRule(
      snapshot({
        mailRefusals: [row({ count: 7 }), row({ keyPrefix: "gsk_zz99", agentId: null })],
      }),
    );
    expect(out.map((f) => f.dedupe)).toEqual([
      "mail.non_atlas_key:ab12cd34:2026-11-12",
      "mail.non_atlas_key:zz99:2026-11-12",
    ]);
    expect(out[0]?.summary).toContain("7 vezes");
  });

  it("keys the finding on the Lisbon day of the newest refusal, not the tick's", () => {
    // 23:59 Lisbon on 11 Nov (UTC+0 in November), seen by the 00:01 tick on 12 Nov.
    const late = snapshot({
      now: new Date("2026-11-12T00:01:00Z"),
      mailRefusals: [row({ lastAt: "2026-11-11T23:59:00Z" })],
    });
    expect(mailNonAtlasKeyRule(late)[0]?.dedupe).toBe("mail.non_atlas_key:ab12cd34:2026-11-11");
  });

  it("never writes a gsk_ key into the summary (evaluate redacts the rest)", () => {
    const { findings } = evaluate(snapshot({ mailRefusals: [row()] }), DEFAULT_SENTINEL_CONFIG);
    const f = findings.find((x) => x.rule === "mail.non_atlas_key");
    expect(f?.summary).not.toMatch(/gsk_/);
    expect(f?.summary).not.toContain("[redacted]");
  });

  it("interrupts Alex even past the 6-a-day cap, labelled in words", () => {
    expect(isCapExempt("mail.non_atlas_key")).toBe(true);
    const plan = formatAlert(
      [
        {
          id: 1,
          createdAt: NOW.toISOString(),
          rule: "mail.non_atlas_key",
          severity: "critical",
          mandateId: null,
          actionTaken: "none",
          summary: "Correio: a chave ab12cd34… pediu acesso ao correio 1 vez.",
        },
      ],
      { now: NOW, sentToday: 0, siteUrl: null },
      DEFAULT_SENTINEL_CONFIG,
      "normal",
    );
    expect(plan.subject).toContain("Correio pedido por outra chave");
  });
});
