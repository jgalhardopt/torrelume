/**
 * @vitest-environment node
 *
 * The known-good key set: bounded, least recently used evicted first,
 * forgotten after 24 hours or on a failed check. And: every per-address budget counts an IPv6 /64
 * as one caller.
 */
import { describe, expect, it } from "vitest";

import { createRateLimiter } from "@/lib/ratelimit";

import {
  MCP_AUTH_FAILURES_PER_IP,
  MCP_AUTH_ROWS,
  MCP_BLOCKED_IP_PROBES,
  MCP_DRAINER_PER_WINDOW,
  MCP_GUARD_MAX_TRACKED,
  MCP_KNOWN_KEYS_MAX,
  MCP_KNOWN_KEY_TTL_MS,
  MCP_WINDOW_MS,
  admitUnverified,
  chargeFailure,
  cleanIp,
  createMcpGuardState,
  dueAuthFailureRows,
  ipBlockedFor,
  isDrainer,
  knownGood,
  noteFailedKey,
  recordUnverifiedFailure,
  rememberVerified,
} from "./guard";

const identity = { keyPrefix: "gsk_TEST", mandateId: "m", agentId: "a" };

describe("known-good keys", () => {
  it("is bounded and evicts the least recently used key", () => {
    const state = createMcpGuardState();
    for (let i = 0; i < MCP_KNOWN_KEYS_MAX; i++) rememberVerified(state, `k${i}`, identity, 1_000);
    expect(knownGood(state, "k0", 2_000)).toBe(true); // k0 is now the most recently used
    rememberVerified(state, "new", identity, 3_000);
    expect(state.known.size).toBe(MCP_KNOWN_KEYS_MAX);
    expect(knownGood(state, "k0", 4_000)).toBe(true);
    expect(knownGood(state, "k1", 4_000)).toBe(false); // the oldest untouched one went
    expect(knownGood(state, "new", 4_000)).toBe(true);
  });

  it("forgets a key 24 hours after it last passed the check", () => {
    const state = createMcpGuardState();
    rememberVerified(state, "k", identity, 0);
    expect(knownGood(state, "k", MCP_KNOWN_KEY_TTL_MS - 1)).toBe(true);
    // Being looked at does not extend it: only passing the check again does.
    expect(knownGood(state, "k", MCP_KNOWN_KEY_TTL_MS)).toBe(false);
    expect(state.known.has("k")).toBe(false);
  });

  it("forgets a key the moment it fails a check", () => {
    const state = createMcpGuardState();
    rememberVerified(state, "k", identity, 0);
    noteFailedKey(state, "k", 10);
    expect(knownGood(state, "k", 20)).toBe(false);
  });
});

describe("an IPv6 caller that rotates inside its /64", () => {
  /** A new address in 2001:db8:0:1::/64 for every n. */
  const rotating = (n: number): string => `2001:db8:0:1:${(n + 1).toString(16)}::1`;
  const NEIGHBOUR = "2001:db8:0:2::1";

  it("spends one failure budget and is blocked, whichever address it uses next", () => {
    const state = createMcpGuardState();
    const limiter = createRateLimiter(() => 1_000);
    for (let i = 0; i < MCP_AUTH_FAILURES_PER_IP.limit; i++) {
      expect(chargeFailure(limiter, state, rotating(i), 1_000).ok).toBe(true);
    }
    expect(chargeFailure(limiter, state, rotating(5_000), 1_000).ok).toBe(false);
    expect(ipBlockedFor(state, rotating(9_999), 1_000)).toBeGreaterThan(0);
    expect(cleanIp(state, rotating(9_999), 1_000)).toBe(false);
    expect(state.lastFailure.size).toBe(1);

    expect(ipBlockedFor(state, NEIGHBOUR, 1_000)).toBe(0);
    expect(cleanIp(state, NEIGHBOUR, 1_000)).toBe(true);
  });

  it("shares one probe bucket once blocked", () => {
    const state = createMcpGuardState();
    const limiter = createRateLimiter(() => 1_000);
    for (let i = 0; i <= MCP_AUTH_FAILURES_PER_IP.limit; i++) {
      chargeFailure(limiter, state, rotating(i), 1_000);
    }
    const answers = Array.from({ length: MCP_BLOCKED_IP_PROBES.burst + 3 }, (_, i) =>
      admitUnverified(state, rotating(i), `key-${i}`, 1_000),
    );
    expect(answers.filter((answer) => answer === "ok")).toHaveLength(MCP_BLOCKED_IP_PROBES.burst);
    expect(answers.slice(MCP_BLOCKED_IP_PROBES.burst)).toEqual(["blocked", "blocked", "blocked"]);
  });

  it("is recognised as the one draining the shared lookup budget", () => {
    const state = createMcpGuardState();
    for (let i = 0; i < MCP_DRAINER_PER_WINDOW; i++) {
      admitUnverified(state, rotating(i), `key-${i}`, 1_000);
    }
    expect(isDrainer(state, rotating(9_999), 1_000)).toBe(true);
    expect(isDrainer(state, NEIGHBOUR, 1_000)).toBe(false);
  });

  it("writes one audit row per window, naming the network", () => {
    const state = createMcpGuardState();
    const rows = Array.from({ length: 50 }, (_, i) =>
      recordUnverifiedFailure(state, rotating(i), "missing_key", 1_000),
    ).filter((row) => row !== null);
    expect(rows).toEqual([
      expect.objectContaining({
        ip: "2001:db8:0:1::/64",
        metadata: expect.objectContaining({ count: 1 }),
      }),
    ]);
    expect(dueAuthFailureRows(state, 1_000 + MCP_WINDOW_MS)).toEqual([
      expect.objectContaining({
        ip: "2001:db8:0:1::/64",
        metadata: expect.objectContaining({ count: 49 }),
      }),
    ]);
  });

  it("keeps an IPv4 address as it is and an unknown caller without one", () => {
    const state = createMcpGuardState();
    expect(recordUnverifiedFailure(state, "203.0.113.9", "missing_key", 1_000)?.ip).toBe(
      "203.0.113.9",
    );
    expect(recordUnverifiedFailure(state, null, "missing_key", 1_000)?.ip).toBeNull();
  });
});

describe("audit rows from many addresses", () => {
  const address = (n: number): string => `10.${n >> 16}.${(n >> 8) & 255}.${n & 255}`;
  const count = (row: { metadata: Record<string, unknown> }): number => Number(row.metadata.count);

  it("6,000 addresses give the budget's rows, not 6,000, and no attempt is lost", () => {
    const state = createMcpGuardState();
    const attempts = 6_000;
    const written = Array.from({ length: attempts }, (_, i) =>
      recordUnverifiedFailure(state, address(i), "missing_key", 1_000),
    ).filter((row) => row !== null);
    expect(written).toHaveLength(MCP_AUTH_ROWS.burst);
    expect(state.authFailures.size).toBeLessThanOrEqual(MCP_GUARD_MAX_TRACKED);

    // Nothing more until the budget has a token again, then one row for all of them.
    expect(dueAuthFailureRows(state, 1_000 + MCP_WINDOW_MS)).toEqual([]);
    const later = dueAuthFailureRows(state, 1_000 + 300_000);
    expect(later).toHaveLength(1);
    expect(later[0]).toMatchObject({ ip: null, metadata: { reasons: { missing_key: 5_970 } } });
    expect(later[0]?.metadata.address_windows).toBe(attempts - MCP_AUTH_ROWS.burst);
    expect([...written, ...later].reduce((sum, row) => sum + count(row), 0)).toBe(attempts);
  });

  it("a day of rotating addresses stays within the budget", () => {
    const state = createMcpGuardState();
    let rows = 0;
    const day = 24 * 60 * 60;
    for (let second = 0; second < day; second += 5) {
      const at = second * 1_000;
      rows += dueAuthFailureRows(state, at).length;
      if (recordUnverifiedFailure(state, address(second), "malformed_key", at) !== null) rows += 1;
    }
    expect(rows).toBeLessThanOrEqual(MCP_AUTH_ROWS.burst + day * MCP_AUTH_ROWS.perSecond + 1);
  });
});
