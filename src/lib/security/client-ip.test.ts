/** @vitest-environment node */
import { afterEach, describe, expect, it, vi } from "vitest";

import { clientIp, ipBucket } from "./client-ip";

const from = (forwarded: string): Headers => new Headers({ "x-forwarded-for": forwarded });

afterEach(() => vi.unstubAllEnvs());

describe("clientIp", () => {
  it("takes the hop the nearest proxy wrote, not the one the client sent", () => {
    expect(clientIp(from("203.0.113.9"))).toBe("203.0.113.9");
    expect(clientIp(from("1.1.1.1, 203.0.113.9"))).toBe("203.0.113.9");
    expect(
      clientIp(new Request("http://app.test", { headers: from("6.6.6.6,198.51.100.4") })),
    ).toBe("198.51.100.4");
  });

  it("counts back over the configured number of trusted proxies", () => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", "2");
    expect(clientIp(from("6.6.6.6, 203.0.113.9, 10.0.0.2"))).toBe("203.0.113.9");
    // Shorter than the configured chain: a proxy was bypassed, so nothing in it is trusted.
    expect(clientIp(from("6.6.6.6"))).toBeNull();
  });

  it.each(["0", "-1", "1.5", "many", "99"])("ignores the setting %s", (value) => {
    vi.stubEnv("TRUSTED_PROXY_HOPS", value);
    expect(clientIp(from("6.6.6.6, 203.0.113.9"))).toBe("203.0.113.9");
  });

  it("accepts valid addresses only", () => {
    expect(clientIp(new Headers())).toBeNull();
    expect(clientIp(new Headers({ "x-real-ip": "203.0.113.9" }))).toBeNull();
    for (const junk of ["", "unknown", "203.0.113.9:443", "<b>", "1.2.3", "203.0.113.9,"]) {
      expect(clientIp(from(junk)), junk).toBeNull();
    }
  });

  it("reduces an IPv4-mapped address and drops a zone id", () => {
    expect(clientIp(from("::ffff:203.0.113.9"))).toBe("203.0.113.9");
    expect(clientIp(from("FE80::1%eth0"))).toBe("fe80::1");
  });
});

describe("ipBucket", () => {
  it("keeps an IPv4 address and gives unknown callers one bucket", () => {
    expect(ipBucket("203.0.113.9")).toBe("203.0.113.9");
    expect(ipBucket(null)).toBe("unknown");
  });

  it("puts a whole /64 in one bucket and the next /64 in another", () => {
    expect(ipBucket("2001:db8:0:1::1")).toBe("2001:db8:0:1::/64");
    expect(ipBucket("2001:db8:0:1:ffff:ffff:ffff:ffff")).toBe("2001:db8:0:1::/64");
    expect(ipBucket("2001:0db8:0000:0001:0000:0000:0000:0002")).toBe("2001:db8:0:1::/64");
    expect(ipBucket("2001:db8:0:2::1")).toBe("2001:db8:0:2::/64");
  });

  it("expands the short forms", () => {
    expect(ipBucket("::1")).toBe("0:0:0:0::/64");
    expect(ipBucket("2001:db8::")).toBe("2001:db8:0:0::/64");
    expect(ipBucket("64:ff9b::203.0.113.9")).toBe("64:ff9b:0:0::/64");
  });
});
