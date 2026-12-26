/**
 * @vitest-environment node
 *
 * The mail host guard (SSRF): mocked resolver, no real DNS.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { assertMailPort, resolveMailHost } from "./net";
import { checkRemoteImageUrl, type Resolver } from "./ssrf";

const resolverOf =
  (map: Record<string, string[]>): Resolver =>
  async (host) => {
    const list = map[host];
    if (!list) throw Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" });
    return list.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }));
  };

const resolve = resolverOf({
  "imap.provider.example": ["93.184.215.14", "2a02:4780::1"],
  "rebind.example.test": ["93.184.215.14", "192.168.1.10"],
  "tailnet.example.test": ["100.64.0.9"],
  "meta.example.test": ["169.254.169.254"],
  "loop.example.test": ["127.0.0.1"],
  "ula.example.test": ["fd7a:115c:a1e0::1"],
  "zero.example.test": ["0.0.0.0"],
  "v6loop.example.test": ["::1"],
  "mapped.example.test": ["::ffff:10.0.0.1"],
});

describe("resolveMailHost", () => {
  it("returns the vetted address and keeps the name for TLS", async () => {
    expect(await resolveMailHost("IMAP.Provider.example.", resolve)).toEqual({
      address: "93.184.215.14",
      family: 4,
      servername: "imap.provider.example",
    });
  });

  it.each([
    "127.0.0.1",
    "10.0.0.5",
    "93.184.216.34", // even a public IP literal: the name is what TLS checks
    "[::1]",
    "::1",
    "2130706433",
    "0x7f.1",
    "localhost",
    "home-server",
    "home-server.example.ts.net",
    "printer.local",
    "db.internal",
    "under_score.example.test",
    "",
  ])("%j is blocked without asking DNS", async (host) => {
    const spy = vi.fn(resolve);
    await expect(resolveMailHost(host, spy)).rejects.toMatchObject({ code: "host_blocked" });
    expect(spy).not.toHaveBeenCalled();
  });

  it.each([
    "rebind.example.test",
    "tailnet.example.test",
    "meta.example.test",
    "loop.example.test",
    "ula.example.test",
    "zero.example.test",
    "v6loop.example.test",
    "mapped.example.test",
  ])("%s resolves to a private address and is blocked", async (host) => {
    await expect(resolveMailHost(host, resolve)).rejects.toMatchObject({ code: "host_blocked" });
  });

  it("an unknown name is connect_failed, not blocked", async () => {
    await expect(resolveMailHost("nowhere.example.test", resolve)).rejects.toMatchObject({
      code: "connect_failed",
    });
  });
});

describe("a name whose answer changes between check and connect", () => {
  it("is asked once: the caller gets the address that was checked", async () => {
    const answers = [["93.184.216.34"], ["127.0.0.1"]];
    const flip = vi.fn(async () =>
      (answers.shift() ?? ["127.0.0.1"]).map((address) => ({ address, family: 4 })),
    );
    const target = await resolveMailHost("flip.example.test", flip);
    expect(target.address).toBe("93.184.216.34");
    expect(flip).toHaveBeenCalledTimes(1);
    // The next connection asks again and is refused.
    await expect(resolveMailHost("flip.example.test", flip)).rejects.toMatchObject({
      code: "host_blocked",
    });
  });
});

describe("MAIL_PRIVATE_HOSTS", () => {
  afterEach(() => vi.unstubAllEnvs());
  const lan = resolverOf({
    "mail.home.lan": ["192.168.1.10"],
    "other.home.lan": ["192.168.1.11"],
    "mail.example.test": ["10.0.0.5"],
    "meta.home.lan": ["169.254.169.254"],
    "azure.home.lan": ["168.63.129.16"],
    "v6meta.home.lan": ["fd00:ec2::254"],
    "mapped.home.lan": ["::ffff:169.254.169.254"],
  });

  it("allows exactly the names it lists", async () => {
    vi.stubEnv("MAIL_PRIVATE_HOSTS", " Mail.Home.Lan. , mail.example.test");
    await expect(resolveMailHost("mail.home.lan", lan)).resolves.toMatchObject({
      address: "192.168.1.10",
      servername: "mail.home.lan",
    });
    await expect(resolveMailHost("mail.example.test", lan)).resolves.toMatchObject({
      address: "10.0.0.5",
    });
    await expect(resolveMailHost("other.home.lan", lan)).rejects.toMatchObject({
      code: "host_blocked",
    });
  });

  it("never opens the metadata addresses, IP literals or bare names", async () => {
    const names = ["meta.home.lan", "azure.home.lan", "v6meta.home.lan", "mapped.home.lan"];
    vi.stubEnv("MAIL_PRIVATE_HOSTS", [...names, "192.168.1.10", "localhost", "*"].join(","));
    for (const host of [...names, "192.168.1.10", "localhost"]) {
      await expect(resolveMailHost(host, lan), host).rejects.toMatchObject({
        code: "host_blocked",
      });
    }
  });

  it("does not open the image proxy", async () => {
    vi.stubEnv("MAIL_PRIVATE_HOSTS", "mail.home.lan");
    expect(await checkRemoteImageUrl("https://mail.home.lan/x.png", lan)).toMatchObject({
      ok: false,
    });
  });
});

describe("assertMailPort", () => {
  it.each([
    ["imap", 993],
    ["imap", 143],
    ["smtp", 465],
    ["smtp", 587],
    ["smtp", 25],
  ] as const)("%s %i is allowed", (kind, port) => {
    expect(() => assertMailPort(kind, port)).not.toThrow();
  });

  it.each([
    ["imap", 22],
    ["imap", 465],
    ["smtp", 993],
    ["smtp", 6379],
    ["smtp", 5432],
  ] as const)("%s %i is refused", (kind, port) => {
    expect(() => assertMailPort(kind, port)).toThrow(expect.objectContaining({ code: "invalid" }));
  });
});
