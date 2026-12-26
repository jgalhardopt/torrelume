/**
 * In-memory sliding-window rate limiter (docs/02 §1.5, docs/00 §6).
 *
 * A key (an IP, a token hash, …) keeps the timestamps of its hits inside the
 * current window. A hit is allowed while fewer than `limit` timestamps are still
 * inside `windowMs`; otherwise the caller is told how long to wait for the
 * oldest one to fall out (`retryAfterMs` → the `Retry-After` header).
 *
 * **Per-instance.** The counters live in this process's heap, so N Node
 * processes give N × limit. It is sized for a single Node process; a
 * horizontally scaled deployment would need a shared store (a table in Postgres,
 * or a limit in the reverse proxy). Counters also reset on deploy — acceptable for abuse control,
 * not for billing or quotas.
 *
 * The clock is injectable so the tests never sleep, and every call prunes its
 * own key while a cheap periodic sweep drops keys nobody has touched for a full
 * window (otherwise a scan of random tokens would grow the map forever).
 */

export interface RateLimitOptions {
  /** Maximum hits allowed inside the window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

export interface RateLimitResult {
  /** `false` when the caller is over the limit and must be answered with 429. */
  ok: boolean;
  /** Hits still available in the current window (0 when `ok` is false). */
  remaining: number;
  /** Milliseconds until the next hit would be allowed; 0 while `ok` is true. */
  retryAfterMs: number;
}

export interface RateLimiter {
  /** Records a hit against `key` and reports whether it is allowed. */
  check(key: string, options: RateLimitOptions): RateLimitResult;
  /** Forgets one key, or every key when `key` is omitted. Tests and admin tools. */
  reset(key?: string): void;
  /** Number of tracked keys — exposed for the pruning tests. */
  size(): number;
}

/** How often the sweep runs, as a multiple of the window being enforced. */
const SWEEP_EVERY_MS = 60_000;

/** `Retry-After` is expressed in whole seconds (RFC 9110 §10.2.3). */
export function retryAfterSeconds(retryAfterMs: number): number {
  return Math.max(1, Math.ceil(retryAfterMs / 1000));
}

interface Bucket {
  /** Ascending hit timestamps still inside the window. */
  hits: number[];
  /** When the newest hit landed; drives the sweep. */
  lastSeen: number;
  /** The window this key was last measured against, so the sweep can expire it. */
  windowMs: number;
}

/**
 * Builds an isolated limiter. `now` defaults to `Date.now`; pass a fake clock in
 * tests. Nothing is shared between two limiters, so a test never leaks into the
 * module-level one.
 */
export function createRateLimiter(now: () => number = Date.now): RateLimiter {
  const buckets = new Map<string, Bucket>();
  let lastSweep = now();

  function sweep(at: number): void {
    for (const [key, bucket] of buckets) {
      if (at - bucket.lastSeen >= bucket.windowMs) buckets.delete(key);
    }
    lastSweep = at;
  }

  return {
    check(key: string, options: RateLimitOptions): RateLimitResult {
      const { limit, windowMs } = options;
      const at = now();

      if (at - lastSweep >= SWEEP_EVERY_MS) sweep(at);

      // A non-positive limit blocks everything; treat it as a closed door rather
      // than dividing by zero further down.
      if (limit <= 0) return { ok: false, remaining: 0, retryAfterMs: windowMs };

      const cutoff = at - windowMs;
      const bucket = buckets.get(key);
      const hits = bucket === undefined ? [] : bucket.hits.filter((hit) => hit > cutoff);

      if (hits.length >= limit) {
        // `hits` is ascending and non-empty here (length >= limit >= 1).
        const oldest = hits[0] ?? at;
        buckets.set(key, { hits, lastSeen: at, windowMs });
        return {
          ok: false,
          remaining: 0,
          retryAfterMs: Math.max(1, oldest + windowMs - at),
        };
      }

      hits.push(at);
      buckets.set(key, { hits, lastSeen: at, windowMs });
      return { ok: true, remaining: limit - hits.length, retryAfterMs: 0 };
    },

    reset(key?: string): void {
      if (key === undefined) buckets.clear();
      else buckets.delete(key);
      lastSweep = now();
    },

    size(): number {
      return buckets.size;
    },
  };
}

/** The limiter the route handlers share within one Node process. */
const defaultLimiter = createRateLimiter();

/** Records a hit against the process-wide limiter. */
export function rateLimit(key: string, options: RateLimitOptions): RateLimitResult {
  return defaultLimiter.check(key, options);
}

/** Clears the process-wide limiter (used by tests and by `/dev` tooling). */
export function resetRateLimit(key?: string): void {
  defaultLimiter.reset(key);
}
