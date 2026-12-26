/**
 * The `gsk_` API key *format* (docs/02 §1.2), without Node `crypto`.
 *
 * `src/lib/contracts/mandate.ts` checks the shape of a minted key, and the contracts
 * index re-exports it, so a client component that imports `@/lib/contracts` (the guest share page,
 * `GuestTaskRow`) pulled `node:crypto` into the browser bundle and `next build` (webpack) failed.
 * The shape lives here; `./tokens` (key generation, server only) re-exports it unchanged.
 */

/** `Authorization: Bearer gsk_<32 base64url chars>` (docs/02 §1.2). */
export const API_KEY_PREFIX = "gsk_";
/** 24 random bytes encode to exactly 32 base64url chars, no padding. */
export const API_KEY_SECRET_BYTES = 24;
export const API_KEY_SECRET_CHARS = 32;
/** `api_keys.key_prefix` — first 8 chars, shown in the UI (docs/01 §3). */
export const API_KEY_PREFIX_LENGTH = 8;

const API_KEY_RE = new RegExp(`^${API_KEY_PREFIX}[A-Za-z0-9_-]{${API_KEY_SECRET_CHARS}}$`);

export function isApiKeyFormat(candidate: string): boolean {
  return API_KEY_RE.test(candidate);
}
