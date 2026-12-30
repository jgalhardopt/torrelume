/**
 * Pure email gate for the login Server Action.
 *
 * Lives outside `actions.ts` because a `"use server"` module may only export
 * async functions — and because the gate is the security-relevant part, it is
 * unit-tested on its own.
 */

/** Trims, lowercases and shape-checks a form field. Returns `null` when unusable. */
export const normalizeEmail = (raw: unknown): string | null => {
  if (typeof raw !== "string") return null;
  const value = raw.trim().toLowerCase();
  if (value.length === 0 || value.length > 254) return null;
  // Deliberately permissive: Supabase is the authority on deliverability. We
  // only reject shapes that can never be an address.
  if (!/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(value)) return null;
  return value;
};
