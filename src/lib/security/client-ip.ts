import { isIP } from "node:net";

/**
 * Who is calling, for rate limits and audit rows.
 *
 * `X-Forwarded-For` is a list that every proxy appends to, so only its right end can be trusted:
 * whatever a client sends itself ends up on the left. The hop that the nearest trusted proxy wrote
 * is the last one; with two trusted proxies in a row (a CDN in front of Caddy, say) it is the last
 * but one. `TRUSTED_PROXY_HOPS` says how many there are (default 1).
 *
 * The app must not be reachable without a proxy that sets the header: a caller who talks to the
 * port directly writes the whole list. `X-Real-IP` is not read at all, because a proxy that does
 * not set it passes on the client's own value.
 */

/** The unknown caller's bucket: everyone without a usable address shares one budget. */
export const UNKNOWN_IP_BUCKET = "unknown";

const MAX_TRUSTED_HOPS = 10;

function trustedHops(): number {
  const value = Number(process.env.TRUSTED_PROXY_HOPS ?? "");
  return Number.isInteger(value) && value >= 1 && value <= MAX_TRUSTED_HOPS ? value : 1;
}

/** A valid address without zone id, IPv4-mapped IPv6 reduced to its IPv4; anything else is null. */
function normaliseIp(raw: string): string | null {
  const value = raw.trim().replace(/%.*$/, "").toLowerCase();
  const version = isIP(value);
  if (version === 0) return null;
  if (version === 4) return value;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(value)?.[1];
  return mapped !== undefined && isIP(mapped) === 4 ? mapped : value;
}

/** The caller's address, or null when no trusted proxy named a valid one. */
export function clientIp(source: Request | Headers): string | null {
  const headers = source instanceof Headers ? source : source.headers;
  const hops = headers.get("x-forwarded-for")?.split(",") ?? [];
  return normaliseIp(hops[hops.length - trustedHops()] ?? "");
}

/** The first four groups of a valid IPv6 address, `::` and an embedded IPv4 tail expanded. */
function ipv6Network(ip: string): string {
  const [head = "", tail] = ip.split("::");
  const groups = (part: string): string[] =>
    part === ""
      ? []
      : part.split(":").flatMap((group) => (group.includes(".") ? ["0", "0"] : [group]));
  const left = groups(head);
  const right = tail === undefined ? [] : groups(tail);
  const zeros = Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0");
  return [...left, ...zeros, ...right]
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16))
    .join(":");
}

/**
 * The key a per-address budget is counted under. One IPv6 customer holds at least a /64, so
 * addresses in the same /64 count as one caller (`2001:db8:0:1::/64`, also a valid `inet`).
 */
export function ipBucket(ip: string | null): string {
  if (ip === null) return UNKNOWN_IP_BUCKET;
  return isIP(ip) === 6 ? `${ipv6Network(ip)}::/64` : ip;
}
