// @vitest-environment node
import dgram from "node:dgram";
import dns, { lookup } from "node:dns";
import dnsPromises from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import type { AddressInfo } from "node:net";

import { ImapFlow } from "imapflow";
import { createTransport } from "nodemailer";

import { blockNetwork, connectTarget, isAllowedTarget } from "./network";

/**
 * Real libraries against the wall. 192.0.2.0/24 and 198.51.100.0/24 are reserved for documentation:
 * if the wall had a hole these would time out, not reach anybody. A test only passes on our own
 * error, so "the network is down" cannot pass for "blocked".
 *
 * The patch is for the whole process; Vitest gives every test file its own.
 */
const BLOCKED = { code: "EDEMOBLOCKED" };
const PUBLIC = "192.0.2.1";

let server: http.Server;
let other: http.Server;
let ownPort = 0;

beforeAll(async () => {
  const listen = (answer: string) =>
    new Promise<http.Server>((resolve) => {
      const made = http.createServer((_request, response) => response.end(answer));
      made.listen(0, "127.0.0.1", () => resolve(made));
    });
  server = await listen("own");
  other = await listen("other");
  ownPort = (server.address() as AddressInfo).port;
  blockNetwork(() => ownPort);
});
afterAll(() => {
  server.close();
  other.close();
});

/** Our error, wherever a library put it. */
const blockedCause = (error: unknown): unknown => {
  let current = error as { code?: string; cause?: unknown; errors?: unknown[] } | undefined;
  for (let depth = 0; depth < 5 && current !== undefined; depth += 1) {
    if (current.code === "EDEMOBLOCKED") return current;
    current = (current.errors?.[0] ?? current.cause) as typeof current;
  }
  return error;
};
const failure = async (run: () => Promise<unknown>): Promise<unknown> => {
  try {
    await run();
  } catch (error) {
    return blockedCause(error);
  }
  return "it connected";
};
const event = (socket: NodeJS.EventEmitter) =>
  new Promise((_resolve, reject) => socket.once("error", reject));

describe("the way out is closed", () => {
  it.each<[string, () => Promise<unknown>]>([
    ["fetch, by address", () => fetch(`http://${PUBLIC}/`)],
    ["fetch, by name", () => fetch("https://example.com/")],
    [
      "fetch, to the cloud's metadata address",
      () => fetch("http://169.254.169.254/latest/meta-data"),
    ],
    ["node:https", () => event(https.get(`https://${PUBLIC}/`))],
    ["node:net with options", () => event(net.connect({ host: PUBLIC, port: 25 }))],
    ["node:net with port and host", () => event(net.connect(6379, PUBLIC))],
    ["a socket made by hand", () => event(new net.Socket().connect(443, PUBLIC))],
    ["node:tls", () => event(tls.connect({ host: PUBLIC, port: 993 }))],
    ["a Unix socket", () => event(net.connect("/var/run/docker.sock"))],
    [
      "another program on this machine",
      () => fetch(`http://127.0.0.1:${(other.address() as AddressInfo).port}/`),
    ],
    [
      "dns.lookup",
      () =>
        new Promise((resolve, reject) =>
          dns.lookup("example.com", (e, a) => (e ? reject(e) : resolve(a))),
        ),
    ],
    [
      "dns.lookup, imported by name",
      () =>
        new Promise((resolve, reject) =>
          lookup("example.com", (e, a) => (e ? reject(e) : resolve(a))),
        ),
    ],
    ["dns/promises lookup", () => dnsPromises.lookup("example.com")],
    ["dns/promises resolve4", () => dnsPromises.resolve4("example.com")],
    ["a DNS resolver", () => new dnsPromises.Resolver().resolveTxt("example.com")],
    [
      "a DNS resolver with a callback",
      () =>
        new Promise((resolve, reject) =>
          new dns.Resolver().resolve4("example.com", (e, a) => (e ? reject(e) : resolve(a))),
        ),
    ],
  ])("%s", async (_name, run) => {
    expect(await failure(run)).toMatchObject(BLOCKED);
  });

  it("a WebSocket", async () => {
    const socket = new WebSocket(`ws://${PUBLIC}/`);
    const failed = await new Promise((resolve) => {
      socket.addEventListener("error", () => resolve(true));
      socket.addEventListener("open", () => resolve(false));
    });
    expect(failed).toBe(true);
  });

  it("a datagram", () => {
    const socket = dgram.createSocket("udp4");
    expect(() => socket.send("x", 53, PUBLIC)).toThrow("The demo cannot reach other services.");
    expect(() => socket.connect(53, PUBLIC)).toThrow("The demo cannot reach other services.");
    socket.close();
  });

  it("the mail libraries", async () => {
    const imap = new ImapFlow({
      host: PUBLIC,
      port: 993,
      secure: true,
      auth: { user: "x", pass: "x" },
      logger: false,
    });
    imap.on("error", () => undefined);
    expect(await failure(() => imap.connect())).toMatchObject(BLOCKED);
    const smtp = createTransport({ host: PUBLIC, port: 465, secure: true });
    const error = (await failure(() =>
      smtp.sendMail({ from: "a@example.com", to: "b@example.com", text: "x" }),
    )) as Error;
    expect(error.message).toContain("The demo cannot reach other services.");
  });
});

describe("the app's own port stays open", () => {
  it("answers on this machine", async () => {
    const response = await fetch(`http://127.0.0.1:${ownPort}/`);
    expect(await response.text()).toBe("own");
    const { address } = await dnsPromises.lookup("localhost");
    expect(["127.0.0.1", "::1"]).toContain(address);
  });

  it("nothing is open before the server has a port", () => {
    expect(isAllowedTarget({ port: 80, host: "127.0.0.1" }, Number.NaN)).toBe(false);
    expect(isAllowedTarget({ port: 0, host: "127.0.0.1" }, 0)).toBe(false);
  });

  it.each([
    [{ port: 4010, host: "127.0.0.1" }, true],
    [{ port: "4010", host: "localhost" }, true],
    [{ port: 4010 }, true],
    [{ port: 4010, host: "::1" }, true],
    [{ port: 4010, host: "::ffff:127.0.0.1" }, true],
    [{ port: 4010, host: "127.0.0.1.example.com" }, false],
    [{ port: 4010, host: "localhost.example.com" }, false],
    [{ port: 4010, host: "192.168.1.10" }, false],
    [{ port: 4010, host: "0.0.0.0" }, false],
    [{ port: 5432, host: "127.0.0.1" }, false],
    [{ port: 4010, path: "/tmp/x.sock" }, false],
  ])("%o → %s", (target, allowed) => {
    expect(isAllowedTarget(target, 4010)).toBe(allowed);
  });

  it("reads every form of socket.connect()", () => {
    expect(connectTarget([{ port: 1, host: "a" }])).toEqual({ port: 1, host: "a" });
    expect(connectTarget([1, "a", () => undefined])).toEqual({ port: 1, host: "a" });
    expect(connectTarget([1, () => undefined])).toEqual({ port: 1, host: undefined });
    expect(connectTarget(["8080", "a"])).toEqual({ port: "8080", host: "a" });
    expect(connectTarget(["/tmp/x"])).toEqual({ path: "/tmp/x" });
    expect(connectTarget([[{ port: 1, host: "a" }, null]])).toEqual({ port: 1, host: "a" });
  });
});
