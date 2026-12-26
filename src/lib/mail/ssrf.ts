import "server-only";

/**
 * Correio (ADR-0024 D3.5) — may the image proxy fetch this URL?
 *
 * `checkRemoteImageUrl` accepts only `https:` on port 443, with no userinfo, a hostname that is not
 * an internal name, and **every** address it resolves to public. It returns the vetted address so the
 * caller pins the connection to it (no second DNS answer between check and fetch) and must run the
 * check again on each redirect target.
 *
 * Blocked: 0/8, 10/8, 100.64/10 (CGNAT, used by Tailscale), 127/8, 168.63.129.16 (Azure's metadata
 * and DNS address, public by number only), 169.254/16, 172.16/12, 192.0.0/24, 192.0.2/24,
 * 192.168/16, 198.18/15,
 * 198.51.100/24, 203.0.113/24, 224/4, 240/4; IPv6 outside 2000::/3, plus 2001::/32 (Teredo),
 * 2001:db8::/32, 2002::/16 (6to4), 64:ff9b::/96 and IPv4-mapped ::ffff:0:0/96 (both embed an IPv4
 * address), ULA, link-local, multicast.
 */
import { BlockList, isIP } from "node:net";
import { lookup } from "node:dns/promises";

export type ResolvedAddress = { address: string; family: number };
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export const defaultResolver: Resolver = (hostname) =>
  lookup(hostname, { all: true, verbatim: true });

const blockedV4 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["168.63.129.16", 32],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blockedV4.addSubnet(net, prefix, "ipv4");
}

const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

const blockedV6 = new BlockList();
for (const [net, prefix] of [
  ["2001::", 32],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["64:ff9b::", 96],
  ["::ffff:0:0", 96],
] as const) {
  blockedV6.addSubnet(net, prefix, "ipv6");
}

/** True for any address the proxy must never reach (private, loopback, link-local, CGNAT…). */
export function isPrivateAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "").split("%")[0]!;
  const family = isIP(ip);
  if (family === 4) return blockedV4.check(ip, "ipv4");
  if (family === 6) {
    // Anything outside global unicast (::, ::1, fc00::/7, fe80::/10, ff00::/8, ::ffff:x…) is out.
    if (!globalV6.check(ip, "ipv6")) return true;
    return blockedV6.check(ip, "ipv6");
  }
  return true; // not an IP at all: refuse
}

const linkLocal = new BlockList();
linkLocal.addSubnet("169.254.0.0", 16, "ipv4");
linkLocal.addSubnet("fe80::", 10, "ipv6");
linkLocal.addAddress("168.63.129.16", "ipv4");
linkLocal.addAddress("fd00:ec2::254", "ipv6");
linkLocal.addAddress("100.100.100.200", "ipv4");

/**
 * Link-local, and the metadata addresses cloud providers use outside it: never a mail server, so
 * refused even for a name the installer allowed. Anything that is not an address counts as one.
 * (`BlockList` also matches the IPv4-mapped IPv6 form of its IPv4 entries.)
 */
export function isLinkLocalAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, "").split("%")[0]!;
  const family = isIP(ip);
  if (family === 0) return true;
  return linkLocal.check(ip, family === 4 ? "ipv4" : "ipv6");
}

const INTERNAL_NAME =
  /(^|\.)(localhost|local|internal|intranet|lan|home|corp|ts\.net|home\.arpa)$/i;

/** Single-label names and the private suffixes (.local, .internal, .ts.net …) never leave the LAN. */
export function isInternalHostname(hostname: string): boolean {
  const host = hostname.replace(/\.$/, "");
  return INTERNAL_NAME.test(host) || !host.includes(".");
}

export type RemoteImageCheck =
  { ok: true; url: URL; address: string; family: 4 | 6 } | { ok: false; reason: string };

export async function checkRemoteImageUrl(
  raw: string,
  resolve: Resolver = defaultResolver,
): Promise<RemoteImageCheck> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "not_https" };
  if (url.username || url.password) return { ok: false, reason: "userinfo" };
  if (url.port && url.port !== "443") return { ok: false, reason: "port" };

  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return { ok: false, reason: "no_host" };

  let addresses: ResolvedAddress[];
  if (isIP(host)) {
    addresses = [{ address: host, family: isIP(host) }];
  } else {
    if (isInternalHostname(host)) return { ok: false, reason: "internal_name" };
    try {
      addresses = await resolve(host);
    } catch {
      return { ok: false, reason: "dns" };
    }
  }
  if (addresses.length === 0) return { ok: false, reason: "dns" };
  if (addresses.some((a) => isPrivateAddress(a.address)))
    return { ok: false, reason: "private_address" };

  const first = addresses[0]!;
  return { ok: true, url, address: first.address, family: first.family === 6 ? 6 : 4 };
}

/** Boolean form of `checkRemoteImageUrl`. */
export async function isSafeRemoteImageUrl(
  raw: string,
  resolve: Resolver = defaultResolver,
): Promise<boolean> {
  return (await checkRemoteImageUrl(raw, resolve)).ok;
}
