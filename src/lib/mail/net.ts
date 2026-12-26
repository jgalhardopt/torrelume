import { tr } from "@/i18n/mail";
import "server-only";

/**
 * Correio (ADR-0024 D1) — where a mail connection may go.
 *
 * `imap_host` / `smtp_host` are typed by a user, so every IMAP and SMTP connection (reading, sending,
 * "Testar ligação") first goes through `resolveMailHost`: the same rules as the image proxy's SSRF
 * guard (`ssrf.ts`). IP literals are refused outright; a name must not be single-label or end in
 * .local/.internal/.ts.net/…; and **every** address it resolves to must be public (no loopback,
 * 10/8, 172.16/12, 192.168/16, CGNAT 100.64/10, link-local incl. 169.254.169.254,
 * 0/8, ULA fc00::/7, ::1, IPv4-mapped IPv6…). The caller then connects to the vetted **address**
 * and passes the hostname as the TLS servername, so the certificate is still checked against the
 * name and a second DNS answer (rebinding) cannot move the connection.
 *
 * A mail server on the installer's own network is possible, but only by name: `MAIL_PRIVATE_HOSTS`
 * lists the server names (comma-separated) that may be internal or resolve to a private address.
 * Link-local addresses (cloud metadata services) stay refused even then.
 *
 * Ports are an allowlist too: IMAP 993 (TLS) / 143 (STARTTLS), SMTP 465 (TLS) / 587 / 25 (STARTTLS).
 */
import { isIP } from "node:net";

import { MailError } from "./errors";
import {
  defaultResolver,
  isInternalHostname,
  isLinkLocalAddress,
  isPrivateAddress,
  type Resolver,
} from "./ssrf";

export const IMAP_PORTS = [993, 143] as const;
export const SMTP_PORTS = [465, 587, 25] as const;

export type MailHostTarget = {
  /** The vetted address to connect to. */
  address: string;
  family: 4 | 6;
  /** The hostname, for TLS SNI and certificate checks. */
  servername: string;
};

const HOSTNAME = /^[a-z0-9]([a-z0-9-]{0,62})(\.[a-z0-9]([a-z0-9-]{0,62}))+$/i;

function blocked(): MailError {
  return new MailError("host_blocked", tr("This mail server is not allowed."));
}

const normaliseHost = (name: string): string => name.trim().toLowerCase().replace(/\.$/, "");

/** The names in `MAIL_PRIVATE_HOSTS`: exact names only, no wildcard and no address. */
function privateHostAllowed(host: string): boolean {
  return (process.env.MAIL_PRIVATE_HOSTS ?? "").split(",").map(normaliseHost).includes(host);
}

export async function resolveMailHost(
  hostname: string,
  resolve: Resolver = defaultResolver,
): Promise<MailHostTarget> {
  const host = normaliseHost(hostname);
  if (!host || host.length > 253) throw blocked();
  if (isIP(host.replace(/^\[|\]$/g, "")) || host.startsWith("[")) throw blocked();
  const ownNetwork = privateHostAllowed(host);
  if (!HOSTNAME.test(host) || (isInternalHostname(host) && !ownNetwork)) throw blocked();
  // A numeric or hex last label (2130706433, 0x7f.1, 10.0.0.010) is an IP in disguise for some
  // resolvers; no real top-level domain looks like that.
  const tld = host.split(".").at(-1)!;
  if (/^\d+$/.test(tld) || /^0x[0-9a-f]*$/i.test(tld)) throw blocked();

  let addresses;
  try {
    addresses = await resolve(host);
  } catch (err) {
    throw new MailError("connect_failed", tr("The mail server name was not found."), {
      cause: err,
    });
  }
  if (addresses.length === 0) {
    throw new MailError("connect_failed", tr("The mail server name was not found."));
  }
  const refused = ownNetwork ? isLinkLocalAddress : isPrivateAddress;
  if (addresses.some((a) => refused(a.address))) throw blocked();

  const first = addresses[0]!;
  return { address: first.address, family: isIP(first.address) === 6 ? 6 : 4, servername: host };
}

export function assertMailPort(kind: "imap" | "smtp", port: number): void {
  const allowed: readonly number[] = kind === "imap" ? IMAP_PORTS : SMTP_PORTS;
  if (!allowed.includes(port)) {
    throw new MailError(
      "invalid",
      tr("{value} port not allowed (use {value2}).", {
        value: kind.toUpperCase(),
        value2: allowed.join(", "),
      }),
    );
  }
}
