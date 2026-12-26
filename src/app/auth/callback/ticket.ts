import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * The signature on the sign-in link that `scripts/admin-code.mjs` prints on the server.
 *
 * Supabase's `token_hash` is only `sha224(address + code)`: whoever knows the address can compute one
 * for every possible code, so an unsigned hash is a guess like a typed code and is limited like one.
 * A signature made with the service-role key says the link comes from the server itself. It names one
 * token, which works once and expires, so it needs no expiry of its own.
 */
export const ticketFor = (tokenHash: string, serviceRoleKey: string): string =>
  createHmac("sha256", serviceRoleKey).update(`sign-in-link:v1:${tokenHash}`).digest("base64url");

export function isSignedTicket(tokenHash: string, signature: string | null): boolean {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  if (signature === null || key === "") return false;
  const expected = Buffer.from(ticketFor(tokenHash, key));
  const given = Buffer.from(signature);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
