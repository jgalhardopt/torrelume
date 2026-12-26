/**
 * @vitest-environment node
 *
 * The clocks in the sentinel's SQL, over a recording client: the owner's day reaches the database as an
 * instant in the instance's time zone, never as a zone name, and the € budget windows stay UTC. The
 * queries themselves run against a real database in the integration run.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_SENTINEL_CONFIG, isCapExempt } from "./config";
import { createPgSentinelStore } from "./pg-store";
import type { SqlClient } from "./store";

const NOW = "2026-11-12T03:00:00.000Z"; // still 11 November in New York

let queries: { text: string; values: readonly unknown[] }[];

function client(): SqlClient {
  const query = async (text: string, values: readonly unknown[] = []) => {
    queries.push({ text, values });
    const rows = text.includes("as month_start")
      ? [{ now: NOW, day_start: "2026-11-12T00:00:00Z", month_start: "2026-11-01T00:00:00Z" }]
      : text.includes("count(distinct notified_at)")
        ? [{ c: 2 }]
        : [];
    return { rows: rows as never[], rowCount: rows.length };
  };
  return { query, transaction: async (fn) => fn({ query }) };
}

const find = (needle: string) => {
  const found = queries.filter((q) => q.text.includes(needle));
  expect(found).toHaveLength(1);
  return found[0]!;
};

beforeEach(() => {
  queries = [];
  // The worker runs in Node: its settings come from the environment, not from <html>.
  vi.stubEnv("APP_TIMEZONE", "America/New_York");
});
afterEach(() => vi.unstubAllEnvs());

describe("the owner's day", () => {
  it("counts today's messages from local midnight, without the events that never use a slot", async () => {
    const store = createPgSentinelStore(client());
    expect(await store.messagesSentToday(new Date(NOW))).toBe(2);
    const { text, values } = find("count(distinct notified_at)");
    expect(values).toEqual(["2026-11-11T05:00:00.000Z"]);
    for (const rule of ["kill_switch", "sentinel.degraded", "mail.non_atlas_key"]) {
      expect(isCapExempt(rule)).toBe(true);
      expect(text).toContain(`'${rule}'`);
    }
  });

  it("counts daily refusals from local midnight and budgets from UTC midnight", async () => {
    const store = createPgSentinelStore(client());
    const snap = await store.loadSnapshot(DEFAULT_SENTINEL_CONFIG, false);
    expect(snap.partErrors).toEqual([]);
    expect(find("sum(daily)").values).toContain("2026-11-11T05:00:00.000Z");
    expect(find("not_mail_key").values).toEqual([NOW, "2026-11-11T05:00:00.000Z"]);
    expect(find("as day_eur").values).toEqual([
      NOW,
      "2026-11-12T00:00:00.000Z",
      "2026-11-01T00:00:00.000Z",
    ]);
    expect(queries.map((q) => q.text).join("\n")).not.toMatch(/Europe\/|America\//);
  });
});
