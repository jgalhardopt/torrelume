/**
 * Hashing helpers. Node `crypto` only — no dependencies.
 *
 * API keys are hashed with plain sha256 (docs/02 §1.2), share tokens with
 * sha256 over `token || pepper` (docs/01 §3 `share_links.token_hash`). Both
 * inputs are high-entropy random strings, so a slow KDF buys nothing here.
 */
import { createHash, timingSafeEqual } from "node:crypto";

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/** `api_keys.key_hash` — sha256 of the raw `gsk_…` key. */
export function hashApiKey(rawKey: string): string {
  return sha256Hex(rawKey);
}

/** `share_links.token_hash` — sha256(token || pepper). */
export function hashShareToken(token: string, pepper: string): string {
  if (pepper.length === 0) {
    throw new Error("share token pepper is empty");
  }
  return sha256Hex(`${token}${pepper}`);
}

/**
 * Length-safe constant-time string comparison. Compares digests of both inputs
 * so differing lengths do not leak through an early return.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const digestA = createHash("sha256").update(a, "utf8").digest();
  const digestB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(digestA, digestB) && a.length === b.length;
}
