/**
 * Who is asking, in the demo. The proxy gives every browser a random id in an HttpOnly cookie:
 *
 *   torrelume-demo = <anchor>.<32 hex>
 *
 * The random half selects the visitor's own sandbox. The anchor is the quarter of an hour the visit
 * began in: all seeded dates are relative to it, so they do not move while someone looks around.
 */
import { createHash, randomBytes } from "node:crypto";

import { clientIp, ipBucket } from "../security/client-ip";
import { addressWatch } from "./address-watch";
import { VISITOR_COOKIE } from "./constants";
import { isDemoPerson, SEE_AS_COOKIE, type DemoPersonKey } from "./see-as";

/** Dates are anchored to this grid, so visitors who arrive together share one frozen baseline. */
export const ANCHOR_STEP_MS = 15 * 60 * 1000;
/** An older anchor is not honoured: the demo would show yesterday as today. */
export const ANCHOR_MAX_AGE_MS = 12 * 60 * 60 * 1000;

export type Visitor = {
  readonly id: string;
  /** Epoch ms, on the `ANCHOR_STEP_MS` grid. */
  readonly anchor: number;
};

export type VisitorContext = {
  readonly visitor: Visitor | null;
  /** The address the per-network limit counts, or null when it is this machine. */
  readonly ip: string | null;
  /** The colleague whose view the visitor chose ("See as"); the owner's when there is none. */
  readonly as?: DemoPersonKey | null;
};

const SHAPE = /^([0-9a-z]{1,8})\.([0-9a-f]{32})$/;

export const anchorOf = (now: number): number => Math.floor(now / ANCHOR_STEP_MS) * ANCHOR_STEP_MS;

export function mintVisitor(now: number = Date.now()): string {
  return `${(anchorOf(now) / ANCHOR_STEP_MS).toString(36)}.${randomBytes(16).toString("hex")}`;
}

/** The visitor behind a cookie value, or null when it is malformed, stale or from the future. */
export function parseVisitor(value: string | null | undefined, now: number): Visitor | null {
  const match = SHAPE.exec(value ?? "");
  if (match === null) return null;
  const anchor = Number.parseInt(match[1] ?? "", 36) * ANCHOR_STEP_MS;
  if (!Number.isSafeInteger(anchor) || anchor > now || now - anchor > ANCHOR_MAX_AGE_MS)
    return null;
  return { id: value as string, anchor };
}

/**
 * The visitor's user id: derived from the cookie, so the app's own per-user limits (chat messages,
 * for one) count each visitor apart, and not reversible to it.
 */
export function visitorUserId(visitor: Visitor | null): string {
  const hex = createHash("sha256")
    .update(`demo-user:${visitor?.id ?? "nobody"}`)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const LOOPBACK = /^(127\.|::1$)/;

/**
 * The caller's network, for the limit on new sandboxes (`@/lib/security/client-ip`). Null means this
 * machine: with no proxy header every visitor would share one address, and a limit on that would
 * close the demo to everybody.
 */
export function networkOf(headers: Headers): string | null {
  if (headers.get("x-forwarded-for") === null) return null;
  const address = clientIp(headers);
  return address !== null && LOOPBACK.test(address) ? null : ipBucket(address);
}

/**
 * The visitor of the request being served, from Next's request scope. Outside one (a build, a
 * background task) there is no visitor: reads see the seed, writes are refused.
 */
export async function requestContext(now: number = Date.now()): Promise<VisitorContext> {
  try {
    const { cookies, headers } = await import("next/headers");
    const [jar, head] = await Promise.all([cookies(), headers()]);
    const visitor = parseVisitor(jar.get(VISITOR_COOKIE)?.value, now);
    addressWatch().see(clientIp(head), visitor?.id ?? null);
    const as = jar.get(SEE_AS_COOKIE)?.value;
    return { visitor, ip: networkOf(head), as: isDemoPerson(as) ? as : null };
  } catch {
    return { visitor: null, ip: null };
  }
}
