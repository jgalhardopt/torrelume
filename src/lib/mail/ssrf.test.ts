/**
 * @vitest-environment node
 *
 * ADR-0024 D3.5 — the image proxy's SSRF guard, with a mocked resolver (no real DNS).
 */
import { describe, expect, it, vi } from "vitest";

import { checkRemoteImageUrl, isPrivateAddress, isSafeRemoteImageUrl, type Resolver } from "./ssrf";

const resolverOf =
  (map: Record<string, string[]>): Resolver =>
  async (host) => {
    const list = map[host];
    if (!list) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    return list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  };

describe("isPrivateAddress", () => {
  it.each([
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "100.64.0.9", // CGNAT (Tailscale)
    "127.0.0.1",
    "169.254.169.254", // cloud metadata
    "172.16.0.1",
    "172.31.255.255",
    "192.168.1.1",
    "192.0.2.1",
    "198.18.0.1",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "fe80::1",
    "fc00::1",
    "fd7a:115c:a1e0::1", // Tailscale IPv6
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "64:ff9b::a00:1",
    "2002:7f00:1::1",
    "2001:db8::1",
    "not-an-ip",
  ])("%s is blocked", (ip) => {
    expect(isPrivateAddress(ip)).toBe(true);
  });

  it.each([
    "93.184.216.34",
    "1.1.1.1",
    "172.32.0.1",
    "2606:4700:4700::1111",
    "[2a00:1450:4003::1]",
  ])("%s is public", (ip) => {
    expect(isPrivateAddress(ip)).toBe(false);
  });
});

describe("checkRemoteImageUrl", () => {
  const resolve = resolverOf({
    "img.example.test": ["93.184.216.34"],
    "dual.example.test": ["93.184.216.34", "2606:4700:4700::1111"],
    "rebind.example.test": ["93.184.216.34", "127.0.0.1"],
    "meta.example.test": ["169.254.169.254"],
    "v6local.example.test": ["::1"],
  });

  it("accepts https to a public host and returns the vetted address to pin", async () => {
    const r = await checkRemoteImageUrl("https://img.example.test/a.png?x=1", resolve);
    expect(r).toMatchObject({ ok: true, address: "93.184.216.34", family: 4 });
  });

  it("checks every resolved address, not only the first", async () => {
    expect(await checkRemoteImageUrl("https://dual.example.test/a.png", resolve)).toMatchObject({
      ok: true,
    });
    expect(await checkRemoteImageUrl("https://rebind.example.test/a.png", resolve)).toEqual({
      ok: false,
      reason: "private_address",
    });
  });

  it.each([
    ["http://img.example.test/a.png", "not_https"],
    ["ftp://img.example.test/a.png", "not_https"],
    ["javascript:alert(1)", "not_https"],
    ["https://user:pw@img.example.test/a.png", "userinfo"],
    ["https://img.example.test:8443/a.png", "port"],
    ["https://meta.example.test/latest", "private_address"],
    ["https://v6local.example.test/a.png", "private_address"],
    ["https://127.0.0.1/a.png", "private_address"],
    ["https://2130706433/a.png", "private_address"], // 127.0.0.1 as one decimal
    ["https://0x7f.1/a.png", "private_address"],
    ["https://[::1]/a.png", "private_address"],
    ["https://[::ffff:10.0.0.1]/a.png", "private_address"],
    ["https://localhost/a.png", "internal_name"],
    ["https://home-server.example.ts.net/a.png", "internal_name"],
    ["https://printer.local/a.png", "internal_name"],
    ["https://intranet/a.png", "internal_name"],
    ["https://nowhere.example.test/a.png", "dns"],
    ["not a url", "invalid_url"],
  ])("%s → %s", async (url, reason) => {
    expect(await checkRemoteImageUrl(url, resolve)).toEqual({ ok: false, reason });
  });

  it("does not ask DNS for an IP literal or an internal name", async () => {
    const spy = vi.fn(resolve);
    await checkRemoteImageUrl("https://10.0.0.1/a.png", spy);
    await checkRemoteImageUrl("https://localhost/a.png", spy);
    expect(spy).not.toHaveBeenCalled();
  });

  it("isSafeRemoteImageUrl is the boolean form", async () => {
    expect(await isSafeRemoteImageUrl("https://img.example.test/a.png", resolve)).toBe(true);
    expect(await isSafeRemoteImageUrl("https://meta.example.test/a.png", resolve)).toBe(false);
  });
});
