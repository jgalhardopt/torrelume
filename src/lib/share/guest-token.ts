/**
 * ADR-0011 — the opaque token that proves who wrote a guest note.
 *
 * The share-link token (in the URL) authorises the *link*; it is shared by everyone the link is
 * handed to, so it cannot distinguish two holders. This second, per-visitor token does: the note
 * routes mint it on the first write, store only its peppered hash on the row, and set it as an
 * HttpOnly cookie. Ownership of a note is then "this browser holds the token whose hash is on the
 * row", not "this caller claims the same name".
 *
 * Node crypto only (the share routes run on the Node runtime). The cookie is scoped to
 * `/api/share` because that is the only surface that reads it; the human-facing page never does.
 */
import { randomBytes } from "node:crypto";

import { hashShareToken } from "@/lib/crypto/hash";
import { isBase64UrlToken } from "@/lib/crypto/tokens";

export const GUEST_COOKIE = "torrelume_guest";

/** Only the note API ever asks for this cookie. */
const COOKIE_PATH = "/api/share";

/** 30 days: long enough that a returning guest can still correct their own note. */
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

/** A 256-bit token, base64url — the same shape and strength as the share token itself. */
export function mintGuestToken(): string {
  return randomBytes(32).toString("base64url");
}

/** `sha256(token || pepper)` — the only form ever persisted. */
export function hashGuestToken(rawToken: string, pepper: string): string {
  return hashShareToken(rawToken, pepper);
}

/** The valid guest token in the request's `Cookie` header, or `null`. */
export function readGuestToken(request: Request): string | null {
  const header = request.headers.get("cookie");
  if (header === null) return null;

  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1) continue;
    if (part.slice(0, separator).trim() !== GUEST_COOKIE) continue;
    const value = part.slice(separator + 1).trim();
    if (isBase64UrlToken(value)) return value;
  }
  return null;
}

/** The `Set-Cookie` value that installs a freshly minted token. */
export function guestCookie(rawToken: string, secure: boolean): string {
  const attributes = [
    `${GUEST_COOKIE}=${rawToken}`,
    `Path=${COOKIE_PATH}`,
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${COOKIE_MAX_AGE_SECONDS}`,
  ];
  if (secure) attributes.push("Secure");
  return attributes.join("; ");
}
