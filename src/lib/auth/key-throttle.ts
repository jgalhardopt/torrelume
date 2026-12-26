/**
 * Request limits for the routes a global API key opens: `/api/webhooks/ingest` and `/api/agent/*`
 * (docs/02 §1.5). The same model as /api/mcp, whose guard it reuses (`src/lib/mcp/guard.ts`):
 *
 *   - **a key that passed** is limited per key, never per address, so one noisy neighbour behind the
 *     same proxy cannot lock the others out;
 *   - **a failing key** is charged to its address, and lookups of keys never seen before share one
 *     budget, so guessing keys costs the database a bounded number of queries;
 *   - **interruptions** (an urgent task, a task that waits on the owner, an approval request) have a
 *     much smaller budget per key: each one costs a triage model call and may reach the owner's
 *     phone.
 *
 * Counters live in the process, like every limiter here (`src/lib/ratelimit.ts`).
 */
import {
  admitUnverified,
  busyCountsAgainst,
  chargeFailure,
  createMcpGuardState,
  ipBlockedFor,
  knownGood,
  noteFailedKey,
  rememberVerified,
  type McpGuardState,
} from "@/lib/mcp/guard";
import type { AgentScope } from "@/lib/contracts/common";
import { createRateLimiter, type RateLimiter } from "@/lib/ratelimit";
import { clientIp } from "@/lib/security/client-ip";

import { requireScope, verifyApiKey, type ApiKeyLookup, type VerifiedApiKey } from "./api-keys";
import { ApiError, isApiError } from "./errors";

/** Four a second sustained: far above a busy worker, far below a loop. */
export const KEY_REQUESTS = { limit: 240, windowMs: 60_000 } as const;
export const KEY_INTERRUPTIONS = { limit: 30, windowMs: 60 * 60_000 } as const;

export interface KeyThrottle {
  /** Before the lookup: throws 429 for an address or a key that has to wait. */
  admit(ip: string | null, keyHash: string): void;
  /** The header held no usable key, or the lookup refused it. */
  failed(ip: string | null, keyHash: string | null): void;
  /** The key passed: counts the request, throws 429 over `KEY_REQUESTS`. */
  passed(keyId: string, keyHash: string): void;
  /** Before a write that can interrupt the owner: throws 429 over `KEY_INTERRUPTIONS`. */
  interrupt(keyId: string): void;
}

export function createKeyThrottle(
  now: () => number = Date.now,
  limiter: RateLimiter = createRateLimiter(now),
  guard: McpGuardState = createMcpGuardState(),
): KeyThrottle {
  const charge = (key: string, limit: { limit: number; windowMs: number }, message: string) => {
    const hit = limiter.check(key, limit);
    if (!hit.ok) throw ApiError.rateLimited(message, hit.retryAfterMs);
  };

  return {
    admit(ip, keyHash) {
      const at = now();
      if (knownGood(guard, keyHash, at)) return;
      const admission = admitUnverified(guard, ip, keyHash, at);
      if (admission === "ok") return;
      if (admission === "blocked" || busyCountsAgainst(guard, ip, at)) {
        chargeFailure(limiter, guard, ip, at);
      }
      throw ApiError.rateLimited(
        admission === "blocked"
          ? "Too many failed key checks from this address"
          : "Too many unverified keys right now; retry",
        Math.max(1_000, ipBlockedFor(guard, ip, at)),
      );
    },

    failed(ip, keyHash) {
      const at = now();
      if (keyHash !== null) noteFailedKey(guard, keyHash, at);
      const hit = chargeFailure(limiter, guard, ip, at);
      if (!hit.ok) {
        throw ApiError.rateLimited(
          "Too many failed key checks from this address",
          hit.retryAfterMs,
        );
      }
    },

    passed(keyId, keyHash) {
      rememberVerified(guard, keyHash, { keyPrefix: null, mandateId: "", agentId: "" }, now());
      charge(`key:${keyId}`, KEY_REQUESTS, "Too many requests with this key");
    },

    interrupt(keyId) {
      charge(
        `interrupt:${keyId}`,
        KEY_INTERRUPTIONS,
        "Too many urgent tasks and approval requests from this key; use priority high or wait",
      );
    },
  };
}

/** The throttle both routes share within one Node process: a key has one budget, not two. */
export const keyThrottle = createKeyThrottle();

/**
 * `verifyApiKey` + scope behind the throttle: what every global-key route starts with. `scope` is
 * null only where the database decides (the mail routes). Without a throttle (unit tests) it is the
 * plain check.
 */
export async function authenticateKey(
  request: Request,
  scope: AgentScope | null,
  deps: { lookupApiKey: ApiKeyLookup; throttle?: KeyThrottle },
): Promise<VerifiedApiKey> {
  const { throttle, lookupApiKey } = deps;
  const ip = clientIp(request);
  let looked: string | null = null;

  let key: VerifiedApiKey;
  try {
    key = await verifyApiKey(request.headers.get("authorization"), (keyHash) => {
      throttle?.admit(ip, keyHash);
      looked = keyHash;
      return lookupApiKey(keyHash);
    });
  } catch (error) {
    if (isApiError(error) && error.code === "unauthorized") throttle?.failed(ip, looked);
    throw error;
  }
  throttle?.passed(key.id, key.keyHash);
  return scope === null ? key : requireScope(key, scope);
}
