// @vitest-environment node
import { NextRequest } from "next/server";

import { VISITOR_COOKIE } from "./constants";
import { demoProxy } from "./proxy";
import { DEMO_ACCESS_TOKEN, DEMO_SESSION_COOKIE, demoSessionCookie } from "./session";
import {
  ANCHOR_MAX_AGE_MS,
  anchorOf,
  mintVisitor,
  networkOf,
  parseVisitor,
  visitorUserId,
} from "./visitor";
import { isOtpSessionFresh, OTP_COOKIE_NAME } from "../supabase/routing";

const NOW = Date.UTC(2026, 5, 17, 9, 37);
const visit = (path: string, cookies: Record<string, string> = {}) =>
  demoProxy(
    new NextRequest(`http://localhost:4010${path}`, {
      headers: {
        cookie: Object.entries(cookies)
          .map(([k, v]) => `${k}=${v}`)
          .join("; "),
      },
    }),
    NOW,
  );

describe("the demo's front door", () => {
  it("signs a new visitor in, for this request and the next ones", () => {
    const response = visit("/sala");
    const visitor = response.cookies.get(VISITOR_COOKIE);
    expect(parseVisitor(visitor?.value, NOW)).not.toBeNull();
    expect(visitor).toMatchObject({ httpOnly: true, sameSite: "lax", maxAge: 1800 });
    expect(response.cookies.get(DEMO_SESSION_COOKIE)?.value).toBe(demoSessionCookie());
    expect(isOtpSessionFresh(response.cookies.get(OTP_COOKIE_NAME)?.value, NOW)).toBe(true);
    // The page rendered by this request reads them from the forwarded headers.
    const forwarded = response.headers.get("x-middleware-request-cookie") ?? "";
    for (const name of [VISITOR_COOKIE, DEMO_SESSION_COOKIE, OTP_COOKIE_NAME])
      expect(forwarded).toContain(`${name}=`);
  });

  it("keeps a visitor, and gives each a different id", () => {
    const mine = mintVisitor(NOW - 60_000);
    expect(visit("/", { [VISITOR_COOKIE]: mine }).cookies.get(VISITOR_COOKIE)?.value).toBe(mine);
    expect(mintVisitor(NOW)).not.toBe(mintVisitor(NOW));
  });

  it.each([
    "x",
    "../../etc",
    `${mintVisitor(NOW)}x`,
    mintVisitor(NOW + 60 * 60_000),
    mintVisitor(NOW - ANCHOR_MAX_AGE_MS - 60 * 60_000),
  ])("replaces the cookie %s", (value) => {
    const next = visit("/", { [VISITOR_COOKIE]: value }).cookies.get(VISITOR_COOKIE)?.value;
    expect(next).not.toBe(value);
    expect(parseVisitor(next, NOW)).not.toBeNull();
  });

  it.each(["/login", "/login/x", "/403", "/auth/callback", "/share/some-token", "/dev/components"])(
    "%s leads to the start page",
    (path) => {
      expect(visit(path).headers.get("location")).toBe("http://localhost:4010/sala");
    },
  );

  it("starts again on sign-out", () => {
    const mine = mintVisitor(NOW);
    const response = visit("/logout", { [VISITOR_COOKIE]: mine });
    expect(response.headers.get("location")).toBe("http://localhost:4010/");
    expect(response.cookies.get(VISITOR_COOKIE)?.value).not.toBe(mine);
  });
});

describe("the demo's session", () => {
  it("is worthless to a real Supabase Auth server: its signature is no signature", () => {
    const [header = "", payload = "", signature = ""] = DEMO_ACCESS_TOKEN.split(".");
    expect(JSON.parse(Buffer.from(header, "base64url").toString())).toEqual({
      alg: "HS256",
      typ: "JWT",
    });
    expect(JSON.parse(Buffer.from(payload, "base64url").toString()).email).toBe(
      "robin@example.com",
    );
    // HMAC-SHA256 is always 32 bytes.
    expect(Buffer.from(signature, "base64url")).toHaveLength(4);
  });
});

describe("visitors", () => {
  it("anchors to the quarter of an hour, so a visit's dates stand still", () => {
    expect(anchorOf(NOW)).toBe(Date.UTC(2026, 5, 17, 9, 30));
    expect(parseVisitor(mintVisitor(NOW), NOW + 3 * 60 * 60_000)?.anchor).toBe(anchorOf(NOW));
  });

  it("gives each a stable user id that does not show the cookie", () => {
    const visitor = parseVisitor(mintVisitor(NOW), NOW)!;
    const id = visitorUserId(visitor);
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(visitorUserId(visitor)).toBe(id);
    expect(visitor.id).not.toContain(id.slice(0, 8));
  });

  it.each([
    ["203.0.113.7", "203.0.113.7"],
    // What the client claims is on the left; what the proxy saw is on the right.
    ["127.0.0.1, 203.0.113.7", "203.0.113.7"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:db8:1:2::9", "2001:db8:1:2::/64"],
    // Not an address: counted together, never free of the limit.
    ["nonsense", "unknown"],
    ["127.0.0.1", null],
    ["::1", null],
    ["::ffff:127.0.0.1", null],
    [null, null],
  ])("counts %s as %s", (header, network) => {
    expect(networkOf(new Headers(header === null ? {} : { "x-forwarded-for": header }))).toBe(
      network,
    );
  });
});
