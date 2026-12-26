/**
 * Opaque credential generation. Node `crypto` only — no dependencies.
 * Formats are frozen by docs/02 §1.2 (API keys) and §1.5 (share tokens).
 */
import { randomBytes } from "node:crypto";

import { API_KEY_PREFIX, API_KEY_PREFIX_LENGTH, API_KEY_SECRET_BYTES } from "./key-format";

// The key *format* has no Node dependency and lives in ./key-format (client-safe); re-exported here
// so every existing import keeps working.
export {
  API_KEY_PREFIX,
  API_KEY_PREFIX_LENGTH,
  API_KEY_SECRET_BYTES,
  API_KEY_SECRET_CHARS,
  isApiKeyFormat,
} from "./key-format";

/** Share tokens are 256-bit → 43 base64url chars (docs/02 §1.5). */
export const SHARE_TOKEN_BYTES = 32;

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

function randomBase64Url(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

/** New machine credential, e.g. `gsk_8Hn…` (32 chars after the prefix). */
export function generateApiKey(): string {
  return `${API_KEY_PREFIX}${randomBase64Url(API_KEY_SECRET_BYTES)}`;
}

/**
 * Lookup helper: the first 8 characters of the key, stored in
 * `api_keys.key_prefix` so a key can be identified in the UI without the hash.
 */
export function apiKeyPrefix(rawKey: string): string {
  return rawKey.slice(0, API_KEY_PREFIX_LENGTH);
}

/** 256-bit opaque guest token for `/share/[token]`. */
export function generateShareToken(): string {
  return randomBase64Url(SHARE_TOKEN_BYTES);
}

export function isBase64UrlToken(candidate: string): boolean {
  return candidate.length > 0 && BASE64URL_RE.test(candidate);
}

/**
 * Extracts the credential from an `Authorization` header.
 * Returns `null` for a missing header or any non-Bearer scheme. The scheme is
 * matched case-insensitively, as RFC 7235 requires.
 */
export function parseBearerToken(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer[ ]+(\S+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}
