/** @vitest-environment node */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { heartbeats } from "@/lib/mail/__fixtures__/outbox-db";

import { recordBeat, runnerState, RUNNER_STALE_MS } from "./heartbeat";

vi.mock("server-only", () => ({}));

const NOW = new Date("2026-12-26T12:00:00.000Z");
const later = (ms: number) => new Date(NOW.getTime() + ms);
const fake = () => {
  const beats = new Map<string, string>();
  return { beats, db: { from: () => heartbeats(beats) } as never };
};

beforeEach(() => vi.stubEnv("CRON_SECRET", "a-secret-that-is-long-enough"));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("runnerState", () => {
  it("never called, then running, then stopped", async () => {
    const { db } = fake();
    expect(await runnerState(db, "mail-outbox", NOW)).toMatchObject({
      running: false,
      reason: "never",
    });
    await recordBeat(db, "mail-outbox", NOW);
    expect(await runnerState(db, "mail-outbox", later(RUNNER_STALE_MS))).toEqual({ running: true });
    expect(await runnerState(db, "mail-outbox", later(RUNNER_STALE_MS + 1))).toEqual({
      running: false,
      reason: "stopped",
      lastRunAt: NOW.toISOString(),
    });
    // One job's beat says nothing about another.
    expect(await runnerState(db, "calendar-remind", NOW)).toMatchObject({ reason: "never" });
  });

  it("without a usable CRON_SECRET nothing can run, whatever the table says", async () => {
    const { db } = fake();
    await recordBeat(db, "mail-outbox", NOW);
    for (const secret of ["", "short"]) {
      vi.stubEnv("CRON_SECRET", secret);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      expect(await runnerState(db, "mail-outbox", NOW)).toMatchObject({ reason: "no_secret" });
    }
  });

  it("a database that cannot answer warns of nothing and stops nothing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const broken = {
      from: () => {
        throw new Error("down");
      },
    } as never;
    await expect(recordBeat(broken, "mail-outbox", NOW)).resolves.toBeUndefined();
    expect(await runnerState(broken, "mail-outbox", NOW)).toEqual({ running: true });
  });
});
