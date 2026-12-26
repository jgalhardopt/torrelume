/**
 * @vitest-environment node
 *
 * One sentinel tick end to end against an in-memory store: findings become events once,
 * pauses happen with them, critical events go out grouped and are stamped only when delivered, and
 * the heartbeat is written even when a step fails.
 */
import { describe, expect, it, vi } from "vitest";

import type { AlertChannels } from "./channels";
import { DEFAULT_SENTINEL_CONFIG as C } from "./config";
import type { RecordOutcome, SentinelStore } from "./store";
import { HARDENED, M_BUILDER, M_REVIEWER, NOW, snapshot } from "./test-fixtures";
import { sentinelTick, type TickDeps, type TickState } from "./tick";
import type { Finding, PendingEvent, Snapshot } from "./types";

interface Event {
  id: number;
  createdAt: string;
  finding: Finding;
  notifiedAt: string | null;
  paused: string[];
}

function memoryStore(initial: Snapshot | Error, preexisting: PendingEvent[] = []) {
  let snap = initial;
  const events: Event[] = [];
  const external: (PendingEvent & { notifiedAt: string | null })[] = preexisting.map((e) => ({
    ...e,
    notifiedAt: null,
  }));
  const heartbeats: Record<string, unknown>[] = [];
  const pausedNow = new Set<string>();
  let sentToday = 0;
  let nextId = 100;
  let clock = NOW;

  const store: SentinelStore = {
    loadSnapshot: vi.fn(async (_config, withHardening: boolean) => {
      if (snap instanceof Error) throw snap;
      return { ...snap, hardening: withHardening ? HARDENED : null };
    }),
    knownDedupe: async (keys) =>
      new Set(events.map((e) => e.finding.dedupe).filter((k) => keys.includes(k))),
    record: async (finding): Promise<RecordOutcome> => {
      if (events.some((e) => e.finding.dedupe === finding.dedupe))
        return { eventId: null, paused: [] };
      const paused = (finding.pause?.mandateIds ?? []).filter((id) => !pausedNow.has(id));
      paused.forEach((id) => pausedNow.add(id));
      nextId += 1;
      events.push({
        id: nextId,
        createdAt: clock.toISOString(),
        finding,
        notifiedAt: null,
        paused,
      });
      return { eventId: nextId, paused };
    },
    pendingCritical: async () => [
      ...events
        .filter((e) => e.finding.severity === "critical" && e.notifiedAt === null)
        .map((e) => ({
          id: e.id,
          createdAt: e.createdAt,
          rule: e.finding.rule,
          severity: e.finding.severity,
          mandateId: e.finding.mandateId,
          actionTaken: e.paused.length ? "paused_mandate" : "none",
          summary: e.finding.summary,
        })),
      ...external.filter((e) => e.notifiedAt === null),
    ],
    messagesSentToday: async () => sentToday,
    markNotified: async (ids) => {
      sentToday += 1;
      for (const e of events) if (ids.includes(e.id)) e.notifiedAt = clock.toISOString();
      for (const e of external) if (ids.includes(e.id)) e.notifiedAt = clock.toISOString();
      return ids.length;
    },
    pauseOnly: async (ids) => {
      const changed = ids.filter((id) => !pausedNow.has(id));
      changed.forEach((id) => pausedNow.add(id));
      return changed;
    },
    heartbeat: async (detail) => {
      heartbeats.push(detail);
      return heartbeats.at(-2) ?? {};
    },
  };
  return {
    store,
    events,
    external,
    heartbeats,
    pausedNow,
    setSnapshot: (s: Snapshot | Error) => (snap = s),
    setClock: (d: Date) => (clock = d),
    setSentToday: (v: number) => (sentToday = v),
    /** The owner resumes a mandate on the Sentinela page. */
    resume: (id: string) => pausedNow.delete(id),
  };
}

const telegramOk = vi.fn(async () => Response.json({ ok: true, result: { message_id: 1 } }));
const channels: AlertChannels = { telegram: { botToken: "1:x", chatId: "1" }, email: null };

function deps(store: SentinelStore, now: Date, overrides: Partial<TickDeps> = {}): TickDeps {
  return {
    store,
    config: C,
    channels,
    channelDeps: { fetch: telegramOk as unknown as typeof fetch },
    siteUrl: "https://control.example.ts.net",
    now: () => now,
    log: () => undefined,
    ...overrides,
  };
}

const later = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

describe("sentinelTick", () => {
  it("records each finding once, pauses with it, and pushes the critical ones after the grouping window", async () => {
    const mem = memoryStore(
      snapshot({
        spend: [{ mandateId: M_BUILDER, dayEur: 6, monthEur: 6 }],
        refusals: [{ mandateId: M_REVIEWER, audit: 4, gateway: 0 }],
      }),
    );
    const state: TickState = { lastHardeningAt: null };

    const first = await sentinelTick(deps(mem.store, NOW), state);
    expect(first).toMatchObject({
      ok: true,
      findings: 2,
      recorded: 2,
      duplicates: 0,
      alert: "grouping",
    });
    expect([...first.paused].sort()).toEqual([M_BUILDER, M_REVIEWER]);
    expect(mem.events.map((e) => e.finding.rule).sort()).toEqual([
      "mandate.out_of_scope",
      "spend.mandate.day_100",
    ]);

    // a minute later: same condition → no new event; the burst goes out as one message
    mem.setClock(later(60));
    const second = await sentinelTick(deps(mem.store, later(60)), state);
    expect(second).toMatchObject({
      recorded: 0,
      duplicates: 2,
      alert: "sent:telegram",
      notified: 2,
    });
    expect(telegramOk).toHaveBeenCalledTimes(1);
    const init = (telegramOk.mock.calls[0] as unknown as [unknown, RequestInit])[1];
    const body = JSON.parse(String(init.body)) as { text: string };
    expect(body.text).toMatch(/^\[CRÍTICO\] Torrelume Sentinela: 2 alertas/);
    expect(mem.events.every((e) => e.notifiedAt !== null)).toBe(true);

    const third = await sentinelTick(deps(mem.store, later(120)), state);
    expect(third.alert).toBe("nothing_pending");
    expect(mem.heartbeats).toHaveLength(3);
    expect(mem.heartbeats[0]).toMatchObject({
      ok: true,
      findings: 2,
      recorded: 2,
      caps: { mode: "soft" },
    });
  });

  it("pushes critical events written by other parts of the app (a leaked secret)", async () => {
    telegramOk.mockClear();
    const leak: PendingEvent = {
      id: 7,
      createdAt: new Date(NOW.getTime() - 120_000).toISOString(),
      rule: "security.secret_leak",
      severity: "critical",
      mandateId: null,
      actionTaken: "none",
      summary: "gitleaks: chave encontrada em fennimoor-app",
    };
    const mem = memoryStore(snapshot(), [leak]);
    const result = await sentinelTick(deps(mem.store, NOW), { lastHardeningAt: null });
    expect(result.alert).toBe("sent:telegram");
    expect(mem.external[0]?.notifiedAt).not.toBeNull();
  });

  it("leaves events un-notified when delivery fails, and stops at the daily cap", async () => {
    const mem = memoryStore(
      snapshot({ refusals: [{ mandateId: M_REVIEWER, audit: 3, gateway: 0 }] }),
    );
    await sentinelTick(deps(mem.store, NOW), { lastHardeningAt: 0 });
    const failing = vi.fn(async () => new Response("bad gateway", { status: 502 }));
    const result = await sentinelTick(
      deps(mem.store, later(90), { channelDeps: { fetch: failing as unknown as typeof fetch } }),
      { lastHardeningAt: 0 },
    );
    expect(result.alert).toBe("delivery_failed");
    expect(result.ok).toBe(false);
    expect(mem.events[0]?.notifiedAt).toBeNull();

    mem.setSentToday(6);
    const capped = await sentinelTick(deps(mem.store, later(150)), { lastHardeningAt: 0 });
    expect(capped.alert).toBe("daily_cap");
    expect(mem.events[0]?.notifiedAt).toBeNull();
  });

  it("still beats (ok: false) when the snapshot cannot be read", async () => {
    const mem = memoryStore(
      new Error("connection refused: postgres://torrelume_sentinel:pw@db/postgres"),
    );
    const result = await sentinelTick(deps(mem.store, NOW), { lastHardeningAt: null });
    expect(result.ok).toBe(false);
    expect(mem.heartbeats).toHaveLength(1);
    expect(mem.heartbeats[0]).toMatchObject({ ok: false });
    expect(JSON.stringify(mem.heartbeats)).not.toContain(":pw@");
  });

  it("runs the catalogue checks every 10 minutes, not every tick", async () => {
    const mem = memoryStore(snapshot());
    const state: TickState = { lastHardeningAt: null };
    await sentinelTick(deps(mem.store, NOW), state);
    await sentinelTick(deps(mem.store, later(60)), state);
    await sentinelTick(deps(mem.store, later(601)), state);
    expect(vi.mocked(mem.store.loadSnapshot).mock.calls.map((c) => c[1])).toEqual([
      true,
      false,
      true,
    ]);
  });

  it("re-pauses a mandate resumed later in the month while still over its hard budget (one event)", async () => {
    const over = snapshot({ spend: [{ mandateId: M_BUILDER, dayEur: 1, monthEur: 55 }] });
    const mem = memoryStore(over);
    const state: TickState = { lastHardeningAt: 0 };
    const first = await sentinelTick(deps(mem.store, NOW), state);
    expect(first.paused).toEqual([M_BUILDER]);
    // The owner resumes it; the month spend is still over 100 %
    mem.resume(M_BUILDER);
    const second = await sentinelTick(deps(mem.store, later(3600)), state);
    expect(second).toMatchObject({ recorded: 0, repaused: [M_BUILDER] });
    expect(mem.pausedNow.has(M_BUILDER)).toBe(true);
    expect(mem.events.filter((e) => e.finding.rule === "spend.mandate.month_100")).toHaveLength(1);
    // a warning-level finding is never re-paused
    const warn = memoryStore(
      snapshot({ spend: [{ mandateId: M_BUILDER, dayEur: 4.5, monthEur: 10 }] }),
    );
    await sentinelTick(deps(warn.store, NOW), { lastHardeningAt: 0 });
    const again = await sentinelTick(deps(warn.store, later(60)), { lastHardeningAt: 0 });
    expect(again.repaused).toEqual([]);
  });

  it("a failed snapshot part and a broken rule each become an event, and the other rules still run", async () => {
    const mem = memoryStore(
      snapshot({
        refusals: [{ mandateId: M_REVIEWER, audit: 3, gateway: 0 }],
        partErrors: [{ part: "hardening", error: "permission denied for pg_proc" }],
      }),
    );
    const result = await sentinelTick(deps(mem.store, NOW), { lastHardeningAt: null });
    expect(result.ok).toBe(false);
    expect(mem.events.map((e) => e.finding.rule).sort()).toEqual([
      "mandate.out_of_scope",
      "sentinel.part_failed",
    ]);
    const failed = mem.events.find((e) => e.finding.rule === "sentinel.part_failed");
    expect(failed?.finding).toMatchObject({ severity: "alert", detail: { subject: "hardening" } });
    expect(mem.heartbeats[0]).toMatchObject({ ok: false, bad_ticks: 1 });
  });

  it("after 5 bad ticks in a row, says 'sentinel degraded' straight to Alex (once an hour)", async () => {
    const direct = vi.fn(async () => Response.json({ ok: true, result: { message_id: 9 } }));
    const mem = memoryStore(new Error("connection refused"));
    const state: TickState = { lastHardeningAt: null };
    const tick = (s: number) =>
      sentinelTick(
        deps(mem.store, later(s), { channelDeps: { fetch: direct as unknown as typeof fetch } }),
        state,
      );
    for (let i = 0; i < 4; i += 1) expect((await tick(i * 60)).degradedAlert).toBeNull();
    const fifth = await tick(240);
    expect(fifth).toMatchObject({ badTicks: 5, degradedAlert: "sent" });
    const init = (direct.mock.calls[0] as unknown as [unknown, RequestInit])[1];
    expect(JSON.parse(String(init.body)).text).toMatch(
      /^\[CRÍTICO\] Torrelume Sentinela degradada/,
    );
    expect((await tick(300)).degradedAlert).toBeNull(); // not again within the hour
    expect((await tick(240 + 3600)).degradedAlert).toBe("sent");
    // a good tick resets the count
    mem.setSnapshot(snapshot());
    expect((await tick(240 + 3660)).badTicks).toBe(0);
  });

  it("passes the process start to the rules: no 'never seen' alert in the first 30 minutes", async () => {
    // A fresh install: the puller beats every minute, the reconciler's timer has not fired yet.
    const fresh = (now: Date) => {
      const beat = new Date(now.getTime() - 60_000).toISOString();
      return snapshot({
        now,
        heartbeats: [
          {
            service: "ledger_puller",
            beatAt: beat,
            detail: { gateway: "ok", gateway_ok_at: beat },
          },
        ],
      });
    };
    const startedAt = new Date(NOW.getTime() - 60_000);
    const mem = memoryStore(fresh(NOW));
    const state: TickState = { lastHardeningAt: 0 };
    const first = await sentinelTick(deps(mem.store, NOW, { startedAt }), state);
    expect(first).toMatchObject({ ok: true, findings: 0, recorded: 0 });
    expect(mem.heartbeats[0]).toMatchObject({ started_at: startedAt.toISOString() });

    // 30 minutes after the start the reconciler still never beat: now it is reported
    mem.setSnapshot(fresh(later(29 * 60)));
    const after = await sentinelTick(deps(mem.store, later(29 * 60), { startedAt }), state);
    expect(after.recorded).toBe(1);
    expect(mem.events.map((e) => [e.finding.rule, e.finding.severity])).toEqual([
      ["liveness.reconciler", "critical"],
    ]);
  });

  it("past the daily cap, a hardening finding still goes out, a budget stop waits", async () => {
    telegramOk.mockClear();
    const pending: PendingEvent[] = [
      {
        id: 1,
        createdAt: new Date(NOW.getTime() - 300_000).toISOString(),
        rule: "spend.mandate.day_100",
        severity: "critical",
        mandateId: null,
        actionTaken: "paused_mandate",
        summary: "budget",
      },
      {
        id: 2,
        createdAt: new Date(NOW.getTime() - 300_000).toISOString(),
        rule: "hardening.pg_net",
        severity: "critical",
        mandateId: null,
        actionTaken: "none",
        summary: "pg_net open",
      },
    ];
    const mem = memoryStore(snapshot(), pending);
    mem.setSentToday(6);
    const result = await sentinelTick(deps(mem.store, NOW), { lastHardeningAt: 0 });
    expect(result.alert).toBe("sent:telegram");
    expect(mem.external.find((e) => e.id === 2)?.notifiedAt).not.toBeNull();
    expect(mem.external.find((e) => e.id === 1)?.notifiedAt).toBeNull();
  });
});
