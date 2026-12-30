/**
 * An address that went to somebody else (ADR-0032 D15). The auth server keeps one account per address, and
 * an account is never deleted, because history hangs from it. So the account of whoever left gives the
 * address up and holds one that no mail reaches: `.invalid` is reserved for that (RFC 2606).
 */
const RELEASED = "@released.invalid";

/** What the account `id` holds from then on. One per account, so two never collide. */
export const releasedAddress = (id: string): string => `${id.toLowerCase()}${RELEASED}`;

export const isReleased = (email: string): boolean => email.toLowerCase().endsWith(RELEASED);
