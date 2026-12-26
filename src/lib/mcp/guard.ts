/**
 * Who gets throttled, and what reaches the audit log, before and around the mandate check
 * (docs/02 §7).
 *
 * Two kinds of caller, two kinds of limit:
 *
 *   - **Verified** (the key passed `agent_mcp_session`): limited per key and per mandate only. One
 *     bad container sharing a source IP with the rest of the fleet cannot lock the fleet out.
 *   - **Failing** (missing, malformed, unknown, revoked or otherwise refused key): charged to the
 *     source IP. Once an IP has used its failure budget it is blocked: a key that already failed is
 *     refused before the database, and any other key not known good waits for that IP's probe
 *     bucket (5 per second, burst 5), so a valid agent sharing the address with a misbehaving
 *     container still gets in at once.
 *   - **Known good**: a key that passed the check in the last 24 hours (a bounded LRU set) skips
 *     the IP block and the global budget entirely; the 60-second verified cache adds the identity
 *     the per-key and per-mandate limits need.
 *   - **Global**: keys not known good share a budget of database lookups (20 per second), so a
 *     scan spread over many addresses still costs the database a bounded number of lookups. 15/s
 *     are shared first come, first served; 5/s are a reserve only for **clean** IPs (no failed
 *     check in the last 10 minutes), so one flooding address cannot drain it for everyone else.
 *     Over budget the answer is 429 (`busy`). It is charged to the IP like a failed check only when
 *     the IP is already dirty or is itself a drainer (more than 5 shared tokens in the last second,
 *     or 15 in the last 3 s), so a flooder is blocked within its burst while a clean IP that merely
 *     met an exhausted pool stays clean and keeps the reserve.
 *
 * Audit rows for unauthenticated failures (missing, malformed, unknown key) are aggregated: at most
 * one row per IP per minute, carrying the count, so nobody without a key can write to the log at
 * will. The first failure of a window is written at once (so an incident is visible immediately);
 * the rest are folded into the next row, written on the IP's next failure after the window or by
 * the sweep at the start of any later request. All addresses together share a budget of rows
 * (`MCP_AUTH_ROWS`): `audit_log` refuses deletes, so a scan from many addresses must not be able to
 * grow it. Over budget, addresses are folded into one row without an address that still carries the
 * exact count of attempts and how many address windows it stands for. Refusals of a key the database knows (revoked, no
 * mandate, paused, …) are written by the database itself, once per check.
 *
 * A key prefix reaches `actor_key_prefix` only if that key passed the session check in the current
 * window (the verified cache below); nothing here ever stores a presented, unverified prefix.
 *
 * Everything is per Node process, like src/lib/ratelimit.ts (torrelume runs as one process).
 */
import type { Json } from "@/lib/db/types";
import type { RateLimitResult, RateLimiter } from "@/lib/ratelimit";
import { UNKNOWN_IP_BUCKET, ipBucket } from "@/lib/security/client-ip";

export const MCP_WINDOW_MS = 60_000;
/** Per verified key: two calls a second sustained is far above what a working agent needs. */
export const MCP_RATE_LIMIT_PER_KEY = { limit: 120, windowMs: MCP_WINDOW_MS } as const;
/** Per mandate, all its keys together. */
export const MCP_RATE_LIMIT_PER_MANDATE = { limit: 240, windowMs: MCP_WINDOW_MS } as const;
/** Failed checks per source IP before its failures answer 429. */
export const MCP_AUTH_FAILURES_PER_IP = { limit: 300, windowMs: MCP_WINDOW_MS } as const;
/** From a blocked IP: never-seen keys that may still reach the database (token bucket). */
export const MCP_BLOCKED_IP_PROBES = { perSecond: 5, burst: 5 } as const;
/** Database lookups for keys not known good, all IPs together: the shared part (token bucket). */
export const MCP_UNVERIFIED_LOOKUPS = { perSecond: 15, burst: 15 } as const;
/** …and the reserve on top of it, which only clean IPs may draw from. */
export const MCP_UNVERIFIED_RESERVE = { perSecond: 5, burst: 5 } as const;
/** An IP is clean when its last failed check is at least this old (or it never had one). */
export const MCP_CLEAN_IP_MS = 10 * 60 * 1000;
/** A drainer took more than this many shared tokens in the last second… */
export const MCP_DRAINER_PER_SECOND = 5;
/** …or more than this many in the last MCP_DRAINER_WINDOW_MS. */
export const MCP_DRAINER_PER_WINDOW = 15;
export const MCP_DRAINER_WINDOW_MS = 3_000;
/** A key that passed the check within this long skips the IP block and the global budget. */
export const MCP_KNOWN_KEY_TTL_MS = 24 * 60 * 60 * 1000;
/** Bound on the known-good set; the least recently used key is evicted first. */
export const MCP_KNOWN_KEYS_MAX = 10_000;
/**
 * Audit rows for unverified failures, all addresses together: 30 at once, then one every 5 minutes.
 * At most ~105 000 rows a year under a permanent attack, so the table needs no pruning.
 */
export const MCP_AUTH_ROWS = { perSecond: 1 / 300, burst: 30 } as const;
/** Bound on every map here, so a scan of random keys or addresses cannot grow memory forever. */
export const MCP_GUARD_MAX_TRACKED = 4096;

/** Reasons counted in the per-IP aggregate (all mean "no verified identity"). */
export type UnverifiedFailure =
  "missing_key" | "malformed_key" | "unknown_key" | "blocked" | "busy";

export interface VerifiedKey {
  keyPrefix: string | null;
  mandateId: string;
  agentId: string;
  at: number;
}

interface TokenBucket {
  tokens: number;
  at: number;
}

interface FailureCount {
  pending: number;
  reasons: Partial<Record<UnverifiedFailure, number>>;
}

interface FailureWindow extends FailureCount {
  lastRowAt: number | null;
}

/** Failures of addresses that got no row of their own. */
interface FailureOverflow extends FailureCount {
  windows: number;
}

export interface McpGuardState {
  verified: Map<string, VerifiedKey>;
  failedKeys: Map<string, number>;
  ipBlockedUntil: Map<string, number>;
  authFailures: Map<string, FailureWindow>;
  /** The row budget, and what waits for its next token. */
  authRows: TokenBucket | null;
  authOverflow: FailureOverflow;
  rateLimitAudits: Map<string, number>;
  /** Blocked IP → its probe bucket. */
  probes: Map<string, TokenBucket>;
  /** Key hash → when it last passed the check; LRU order (oldest first), ≤ MCP_KNOWN_KEYS_MAX. */
  known: Map<string, number>;
  /** The global budget of lookups for keys not known good: shared part and reserve. */
  lookups: TokenBucket | null;
  reserve: TokenBucket | null;
  /** IP → its last failed check (and charged busy), for the reserve's "clean" test. */
  lastFailure: Map<string, number>;
  /** IP → when it drew shared lookup tokens in the last MCP_DRAINER_WINDOW_MS (ascending). */
  draws: Map<string, number[]>;
}

export function createMcpGuardState(): McpGuardState {
  return {
    verified: new Map(),
    failedKeys: new Map(),
    ipBlockedUntil: new Map(),
    authFailures: new Map(),
    authRows: null,
    authOverflow: { windows: 0, pending: 0, reasons: {} },
    rateLimitAudits: new Map(),
    probes: new Map(),
    known: new Map(),
    lookups: null,
    reserve: null,
    lastFailure: new Map(),
    draws: new Map(),
  };
}

/**
 * The audit row the aggregate asks for; the route writes it through append_audit. `ip` is the
 * bucket: an IPv4 address, or an IPv6 network such as `2001:db8:0:1::/64` (both valid `inet`).
 */
export interface AuthFailureRow {
  ip: string | null;
  metadata: Record<string, Json>;
}

function bounded<V>(
  map: Map<string, V>,
  isStale: (value: V) => boolean,
  onDrop: (value: V) => void = () => undefined,
): void {
  if (map.size < MCP_GUARD_MAX_TRACKED) return;
  for (const [key, value] of map) if (isStale(value)) map.delete(key);
  // Still full of live entries: drop the oldest insertions rather than grow.
  while (map.size >= MCP_GUARD_MAX_TRACKED) {
    const oldest = map.entries().next();
    if (oldest.done) break;
    onDrop(oldest.value[1]);
    map.delete(oldest.value[0]);
  }
}

/* ------------------------------- verified ------------------------------- */

export function freshVerified(
  state: McpGuardState,
  keyHash: string,
  now: number,
): VerifiedKey | null {
  const entry = state.verified.get(keyHash);
  return entry !== undefined && now - entry.at < MCP_WINDOW_MS ? entry : null;
}

export function rememberVerified(
  state: McpGuardState,
  keyHash: string,
  identity: Omit<VerifiedKey, "at">,
  now: number,
): void {
  bounded(state.verified, (value) => now - value.at >= MCP_WINDOW_MS);
  state.verified.set(keyHash, { ...identity, at: now });
  state.failedKeys.delete(keyHash);
  // Known good for 24 h: re-inserted so the Map's order stays least-recently-used first.
  state.known.delete(keyHash);
  state.known.set(keyHash, now);
  while (state.known.size > MCP_KNOWN_KEYS_MAX) {
    const oldest = state.known.keys().next();
    if (oldest.done) break;
    state.known.delete(oldest.value);
  }
}

/** Passed the check within MCP_KNOWN_KEY_TTL_MS (and is marked most recently used). */
export function knownGood(state: McpGuardState, keyHash: string, now: number): boolean {
  const at = state.known.get(keyHash);
  if (at === undefined) return false;
  if (now - at >= MCP_KNOWN_KEY_TTL_MS) {
    state.known.delete(keyHash);
    return false;
  }
  state.known.delete(keyHash);
  state.known.set(keyHash, at);
  return true;
}

/** Per key, then per mandate. Charged once per request. */
export function chargeVerified(
  limiter: RateLimiter,
  keyHash: string,
  identity: VerifiedKey,
): RateLimitResult {
  const perKey = limiter.check(`mcp:key:${keyHash}`, MCP_RATE_LIMIT_PER_KEY);
  if (!perKey.ok) return perKey;
  return limiter.check(`mcp:mandate:${identity.mandateId}`, MCP_RATE_LIMIT_PER_MANDATE);
}

/** One 429 audit row per key per window, not one per refused hit. */
export function rateLimitAuditDue(state: McpGuardState, keyHash: string, now: number): boolean {
  const last = state.rateLimitAudits.get(keyHash);
  if (last !== undefined && now - last < MCP_WINDOW_MS) return false;
  bounded(state.rateLimitAudits, (at) => now - at >= MCP_WINDOW_MS);
  state.rateLimitAudits.set(keyHash, now);
  return true;
}

/* -------------------------------- failing -------------------------------- */

/** Milliseconds until the IP's failure budget refills; 0 when it is not exhausted. */
export function ipBlockedFor(state: McpGuardState, ip: string | null, now: number): number {
  const until = state.ipBlockedUntil.get(ipBucket(ip));
  return until !== undefined && until > now ? until - now : 0;
}

/** Charges one failed check to the IP; records when an exhausted budget refills. */
export function chargeFailure(
  limiter: RateLimiter,
  state: McpGuardState,
  ip: string | null,
  now: number,
): RateLimitResult {
  bounded(state.lastFailure, (at) => now - at >= MCP_CLEAN_IP_MS);
  state.lastFailure.set(ipBucket(ip), now);
  const hit = limiter.check(`mcp:fail:${ipBucket(ip)}`, MCP_AUTH_FAILURES_PER_IP);
  if (!hit.ok) {
    bounded(state.ipBlockedUntil, (until) => until <= now);
    state.ipBlockedUntil.set(ipBucket(ip), now + hit.retryAfterMs);
  }
  return hit;
}

export function noteFailedKey(state: McpGuardState, keyHash: string, now: number): void {
  bounded(state.failedKeys, (at) => now - at >= MCP_WINDOW_MS);
  state.failedKeys.set(keyHash, now);
  state.verified.delete(keyHash);
  state.known.delete(keyHash);
}

export function recentlyFailed(state: McpGuardState, keyHash: string, now: number): boolean {
  const at = state.failedKeys.get(keyHash);
  return at !== undefined && now - at < MCP_WINDOW_MS;
}

function recentDraws(state: McpGuardState, ip: string | null, now: number): number[] {
  const bucket = ipBucket(ip);
  const kept = (state.draws.get(bucket) ?? []).filter((at) => now - at < MCP_DRAINER_WINDOW_MS);
  if (kept.length === 0) state.draws.delete(bucket);
  else state.draws.set(bucket, kept);
  return kept;
}

function recordDraw(state: McpGuardState, ip: string | null, now: number): void {
  const kept = recentDraws(state, ip, now);
  bounded(state.draws, (value) => value.every((at) => now - at >= MCP_DRAINER_WINDOW_MS));
  // Only the count matters above the threshold; cap the list so a flood cannot grow it.
  if (kept.length <= MCP_DRAINER_PER_WINDOW) kept.push(now);
  state.draws.set(ipBucket(ip), kept);
}

/** This IP took more than its share of the shared lookup budget recently. */
export function isDrainer(state: McpGuardState, ip: string | null, now: number): boolean {
  const kept = recentDraws(state, ip, now);
  const lastSecond = kept.filter((at) => now - at < 1_000).length;
  return lastSecond > MCP_DRAINER_PER_SECOND || kept.length > MCP_DRAINER_PER_WINDOW;
}

/**
 * Does a `busy` refusal count against this IP (failure budget and lastFailure)? Only when it is
 * already dirty or is a drainer: a busy caused by someone else exhausting the pool does not.
 */
export function busyCountsAgainst(state: McpGuardState, ip: string | null, now: number): boolean {
  return !cleanIp(state, ip, now) || isDrainer(state, ip, now);
}

/** No failed check (or charged busy) from this IP in the last MCP_CLEAN_IP_MS. */
export function cleanIp(state: McpGuardState, ip: string | null, now: number): boolean {
  const at = state.lastFailure.get(ipBucket(ip));
  return at === undefined || now - at >= MCP_CLEAN_IP_MS;
}

function refill(
  bucket: TokenBucket,
  now: number,
  rate: { perSecond: number; burst: number },
): void {
  const elapsed = Math.max(0, now - bucket.at);
  bucket.tokens = Math.min(rate.burst, bucket.tokens + (elapsed * rate.perSecond) / 1000);
  bucket.at = now;
}

/**
 * May a key that is not known good go to the database now? `blocked`: its IP is over the failure
 * budget and the key already failed or the IP's probe bucket is empty. `busy`: the shared lookup
 * budget is spent and the IP may not use the reserve (not clean) or the reserve is spent too.
 * Tokens are taken only when the answer is `ok`.
 */
export function admitUnverified(
  state: McpGuardState,
  ip: string | null,
  keyHash: string,
  now: number,
): "ok" | "blocked" | "busy" {
  let probe: TokenBucket | null = null;
  if (ipBlockedFor(state, ip, now) > 0) {
    if (recentlyFailed(state, keyHash, now)) return "blocked";
    const bucket = ipBucket(ip);
    probe = state.probes.get(bucket) ?? null;
    if (probe === null) {
      bounded(state.probes, (value) => now - value.at >= MCP_WINDOW_MS);
      probe = { tokens: MCP_BLOCKED_IP_PROBES.burst, at: now };
      state.probes.set(bucket, probe);
    }
    refill(probe, now, MCP_BLOCKED_IP_PROBES);
    if (probe.tokens < 1) return "blocked";
  }
  state.lookups ??= { tokens: MCP_UNVERIFIED_LOOKUPS.burst, at: now };
  refill(state.lookups, now, MCP_UNVERIFIED_LOOKUPS);
  if (state.lookups.tokens >= 1) {
    state.lookups.tokens -= 1;
    recordDraw(state, ip, now);
  } else {
    // The reserve is for clean addresses that are not themselves draining the shared part.
    if (!cleanIp(state, ip, now) || isDrainer(state, ip, now)) return "busy";
    state.reserve ??= { tokens: MCP_UNVERIFIED_RESERVE.burst, at: now };
    refill(state.reserve, now, MCP_UNVERIFIED_RESERVE);
    if (state.reserve.tokens < 1) return "busy";
    state.reserve.tokens -= 1;
  }
  if (probe !== null) probe.tokens -= 1;
  return "ok";
}

/* ------------------------------- aggregate ------------------------------- */

/** Takes one row from the shared budget; false when there is none left. */
function takeRow(state: McpGuardState, now: number): boolean {
  state.authRows ??= { tokens: MCP_AUTH_ROWS.burst, at: now };
  refill(state.authRows, now, MCP_AUTH_ROWS);
  if (state.authRows.tokens < 1) return false;
  state.authRows.tokens -= 1;
  return true;
}

/** Moves a window's count into the shared overflow. */
function fold(state: McpGuardState, window: FailureWindow): void {
  if (window.pending === 0) return;
  const { authOverflow: overflow } = state;
  overflow.windows += 1;
  overflow.pending += window.pending;
  for (const [reason, count] of Object.entries(window.reasons) as [UnverifiedFailure, number][]) {
    overflow.reasons[reason] = (overflow.reasons[reason] ?? 0) + count;
  }
}

/** Closes a window: its own row while the budget lasts, else its count goes to the overflow. */
function settle(
  state: McpGuardState,
  bucket: string,
  window: FailureWindow,
  now: number,
): AuthFailureRow | null {
  const row = takeRow(state, now) ? rowFor(bucket, window) : null;
  if (row === null) fold(state, window);
  window.lastRowAt = now;
  window.pending = 0;
  window.reasons = {};
  return row;
}

function rowFor(ip: string, window: FailureCount): AuthFailureRow {
  return {
    ip: ip === UNKNOWN_IP_BUCKET ? null : ip,
    metadata: {
      count: window.pending,
      reasons: window.reasons as Record<string, Json>,
      window_ms: MCP_WINDOW_MS,
    },
  };
}

/**
 * Counts one unverified failure for the IP. Returns the row to write when the IP has had no row in
 * the current window (the count then covers everything since its previous row), else null.
 */
export function recordUnverifiedFailure(
  state: McpGuardState,
  ip: string | null,
  reason: UnverifiedFailure,
  now: number,
): AuthFailureRow | null {
  const bucket = ipBucket(ip);
  let window = state.authFailures.get(bucket);
  if (window === undefined) {
    bounded(
      state.authFailures,
      (value) =>
        value.pending === 0 && (value.lastRowAt === null || now - value.lastRowAt >= MCP_WINDOW_MS),
      (dropped) => fold(state, dropped),
    );
    window = { lastRowAt: null, pending: 0, reasons: {} };
    state.authFailures.set(bucket, window);
  }
  window.pending += 1;
  window.reasons[reason] = (window.reasons[reason] ?? 0) + 1;
  if (window.lastRowAt !== null && now - window.lastRowAt < MCP_WINDOW_MS) return null;
  return settle(state, bucket, window, now);
}

/**
 * Rows owed by IPs whose window has closed with failures still uncounted (the sweep), and the
 * overflow's one row as soon as the budget has room again.
 */
export function dueAuthFailureRows(state: McpGuardState, now: number, max = 20): AuthFailureRow[] {
  const rows: AuthFailureRow[] = [];
  const overflow = state.authOverflow;
  if (overflow.pending > 0 && takeRow(state, now)) {
    const row = rowFor(UNKNOWN_IP_BUCKET, overflow);
    rows.push({ ip: null, metadata: { ...row.metadata, address_windows: overflow.windows } });
    state.authOverflow = { windows: 0, pending: 0, reasons: {} };
  }
  for (const [bucket, window] of state.authFailures) {
    if (rows.length >= max) break;
    if (window.pending === 0) {
      if (window.lastRowAt === null || now - window.lastRowAt >= MCP_WINDOW_MS) {
        state.authFailures.delete(bucket);
      }
      continue;
    }
    if (window.lastRowAt !== null && now - window.lastRowAt < MCP_WINDOW_MS) continue;
    const row = settle(state, bucket, window, now);
    if (row !== null) rows.push(row);
  }
  return rows;
}
